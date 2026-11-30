import { HttpService } from '@nestjs/axios';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { of, throwError } from 'rxjs';
import { QueueMonitorService, RabbitQueueResponse } from '../queue-monitor.service';

describe('QueueMonitorService', () => {
  let service: QueueMonitorService;
  let httpService: { get: jest.Mock; post: jest.Mock };
  let configValues: Record<string, unknown>;

  const makeQueue = (overrides: Partial<RabbitQueueResponse> = {}): RabbitQueueResponse => ({
    name: 'cv-parsing.cv-uploaded',
    messages: 0,
    messages_ready: 0,
    messages_unacknowledged: 0,
    consumers: 1,
    ...overrides,
  });

  beforeEach(async () => {
    configValues = {
      'notificationService.queueMonitor.enabled': true,
      'notificationService.queueMonitor.intervalMs': 60000,
      'notificationService.queueMonitor.alertThreshold': 100,
      'notificationService.queueMonitor.alertCooldownMs': 900000,
      'notificationService.queueMonitor.dlqAlertThreshold': 1,
      'notificationService.queueMonitor.dlqAlertCooldownMs': 1800000,
      'notificationService.queueMonitor.noConsumerAlertThreshold': 10,
      'notificationService.queueMonitor.noConsumerAlertCooldownMs': 600000,
      'notificationService.queueMonitor.consecutiveBreaches': 2,
      'notificationService.queueMonitor.recoveryRatio': 0.8,
      'notificationService.queueMonitor.rabbitManagementUrl': 'http://localhost:15672',
      'notificationService.queueMonitor.rabbitManagementVhost': '/',
      'notificationService.queueMonitor.rabbitManagementUser': 'nexhire',
      'notificationService.queueMonitor.rabbitManagementPass': 'nexhire',
      'notificationService.queueMonitor.telegramBotToken': 'test-bot-token',
      'notificationService.queueMonitor.telegramChatId': 'test-chat-id',
    };

    httpService = {
      get: jest.fn(),
      post: jest.fn().mockReturnValue(of({ data: { ok: true } })),
    };

    const moduleRef = await Test.createTestingModule({
      providers: [
        QueueMonitorService,
        { provide: HttpService, useValue: httpService },
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn((key: string, defaultValue?: unknown) =>
              key in configValues ? configValues[key] : defaultValue,
            ),
          },
        },
      ],
    }).compile();

    service = moduleRef.get(QueueMonitorService);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('ignores *.retry queues for no-consumer alerts', async () => {
    httpService.get.mockReturnValue(
      of({
        data: [
          makeQueue({
            name: 'cv-parsing.cv-uploaded.retry',
            messages: 25,
            messages_ready: 25,
            consumers: 0,
          }),
        ],
      }),
    );

    await service.run();
    await service.run();

    expect(httpService.post).not.toHaveBeenCalled();
  });

  it('requires consecutive breaches before alerting on backlog or no-consumer', async () => {
    const spikeQueue = makeQueue({ name: 'application.cv-parsed', messages: 15, consumers: 0 });
    const healthyQueue = makeQueue({ name: 'application.cv-parsed', messages: 0, consumers: 1 });

    // Single transient tick should not alert
    httpService.get.mockReturnValueOnce(of({ data: [spikeQueue] }));
    await service.run();
    expect(httpService.post).not.toHaveBeenCalled();

    // Clears on next tick -> streak resets
    httpService.get.mockReturnValueOnce(of({ data: [healthyQueue] }));
    await service.run();
    expect(httpService.post).not.toHaveBeenCalled();

    // Two consecutive ticks -> alerts once on the 2nd tick
    httpService.get.mockReturnValueOnce(of({ data: [spikeQueue] }));
    await service.run();
    expect(httpService.post).not.toHaveBeenCalled();

    httpService.get.mockReturnValueOnce(of({ data: [spikeQueue] }));
    await service.run();
    expect(httpService.post).toHaveBeenCalledTimes(1);
  });

  it('alerts DLQ immediately and suppresses duplicate alerts when DLQ count is unchanged', async () => {
    let now = 1_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);

    const dlqOne = makeQueue({ name: 'application.cv-parsed.dlq', messages: 2, consumers: 0 });
    const dlqMore = makeQueue({ name: 'application.cv-parsed.dlq', messages: 5, consumers: 0 });

    // First tick -> alerts immediately
    httpService.get.mockReturnValueOnce(of({ data: [dlqOne] }));
    await service.run();
    expect(httpService.post).toHaveBeenCalledTimes(1);

    // Advance past DLQ cooldown (30m) with same count -> suppressed
    now += 2_000_000;
    httpService.get.mockReturnValueOnce(of({ data: [dlqOne] }));
    await service.run();
    expect(httpService.post).toHaveBeenCalledTimes(1);

    // New DLQ messages arrive after cooldown -> alerts again
    httpService.get.mockReturnValueOnce(of({ data: [dlqMore] }));
    await service.run();
    expect(httpService.post).toHaveBeenCalledTimes(2);
  });

  it('batches multiple queue alerts and multiple recoveries into single digest messages', async () => {
    configValues['notificationService.queueMonitor.consecutiveBreaches'] = 1;

    const q1 = makeQueue({ name: 'job.application-submitted', messages: 20, consumers: 0 });
    const q2 = makeQueue({ name: 'application.matching-completed', messages: 15, consumers: 0 });

    httpService.get.mockReturnValueOnce(of({ data: [q1, q2] }));
    await service.run();

    expect(httpService.post).toHaveBeenCalledTimes(1);
    const alertPayload = httpService.post.mock.calls[0][1] as { text: string };
    expect(alertPayload.text).toContain('2 RabbitMQ queue alerts');
    expect(alertPayload.text).toContain('job.application-submitted');
    expect(alertPayload.text).toContain('application.matching-completed');

    // Both recover in same cycle -> 1 recovery digest
    httpService.get.mockReturnValueOnce(
      of({
        data: [
          makeQueue({ name: 'job.application-submitted', messages: 0, consumers: 1 }),
          makeQueue({ name: 'application.matching-completed', messages: 0, consumers: 1 }),
        ],
      }),
    );
    await service.run();

    expect(httpService.post).toHaveBeenCalledTimes(2);
    const recoveryPayload = httpService.post.mock.calls[1][1] as { text: string };
    expect(recoveryPayload.text).toContain('2 RabbitMQ queues recovered');
  });

  it('applies recovery hysteresis to avoid flapping around the backlog threshold', async () => {
    configValues['notificationService.queueMonitor.consecutiveBreaches'] = 1;

    // Trigger backlog alert at 120/100
    httpService.get.mockReturnValueOnce(of({ data: [makeQueue({ messages: 120, consumers: 1 })] }));
    await service.run();
    expect(httpService.post).toHaveBeenCalledTimes(1);

    // Dips to 95 (still > 80% of 100) -> should NOT send recovered yet
    httpService.get.mockReturnValueOnce(of({ data: [makeQueue({ messages: 95, consumers: 1 })] }));
    await service.run();
    expect(httpService.post).toHaveBeenCalledTimes(1);

    // Drops to 80 (<= 80% of 100) -> sends recovered
    httpService.get.mockReturnValueOnce(of({ data: [makeQueue({ messages: 80, consumers: 1 })] }));
    await service.run();
    expect(httpService.post).toHaveBeenCalledTimes(2);
    const recoveryPayload = httpService.post.mock.calls[1][1] as { text: string };
    expect(recoveryPayload.text).toContain('recovered');
  });

  it('does not lock cooldown when Telegram delivery fails', async () => {
    configValues['notificationService.queueMonitor.consecutiveBreaches'] = 1;

    const dlq = makeQueue({ name: 'cv-parsing.cv-uploaded.dlq', messages: 1, consumers: 0 });
    httpService.get.mockReturnValue(of({ data: [dlq] }));

    // First send fails
    httpService.post.mockReturnValueOnce(throwError(() => new Error('Telegram timeout')));
    await service.run();
    expect(httpService.post).toHaveBeenCalledTimes(1);

    // Next tick retries immediately because cooldown was not locked
    httpService.post.mockReturnValueOnce(of({ data: { ok: true } }));
    await service.run();
    expect(httpService.post).toHaveBeenCalledTimes(2);
  });
});
