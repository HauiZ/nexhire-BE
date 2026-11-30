import { HttpService } from '@nestjs/axios';
import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AxiosError } from 'axios';
import { firstValueFrom } from 'rxjs';
import {
  formatQueueMonitorAlert,
  formatQueueMonitorDigest,
  QueueAlertState,
} from './templates/queue-monitor-alert.template';

export interface RabbitQueueResponse {
  name: string;
  messages: number;
  messages_ready: number;
  messages_unacknowledged: number;
  consumers: number;
}

type QueueAlertKind = 'backlog' | 'dlq' | 'no-consumer';

interface PendingAlert {
  queue: RabbitQueueResponse;
  alertKind: QueueAlertKind;
  alertKey: string;
}

interface PendingRecovery {
  queue: RabbitQueueResponse;
  alertKind: QueueAlertKind;
  activeAlertKeys: string[];
}

@Injectable()
export class QueueMonitorService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(QueueMonitorService.name);
  private timer?: NodeJS.Timeout;
  private running = false;
  private readonly lastAlertAtByQueue = new Map<string, number>();
  private readonly lastAlertedCountByKey = new Map<string, number>();
  private readonly breachStreakByKey = new Map<string, number>();
  private readonly activeAlerts = new Set<string>();

  constructor(
    private readonly httpService: HttpService,
    private readonly configService: ConfigService,
  ) {}

  onModuleInit(): void {
    if (!this.isEnabled()) {
      return;
    }

    const intervalMs = this.intervalMs();
    this.timer = setInterval(() => void this.run(), intervalMs);
    this.timer.unref?.();
    void this.run();
    this.logger.log(
      `RabbitMQ queue monitor started intervalMs=${intervalMs} threshold=${this.alertThreshold()} consecutiveBreaches=${this.consecutiveBreaches()} recoveryRatio=${this.recoveryRatio()} queues=${this.startupQueueDescription()}`,
    );
  }

  onModuleDestroy(): void {
    if (this.timer) {
      clearInterval(this.timer);
    }
  }

  async run(): Promise<void> {
    if (this.running) {
      return;
    }
    this.running = true;
    try {
      const queues = await this.collectQueues();
      const pendingAlerts: PendingAlert[] = [];
      const pendingRecoveries: PendingRecovery[] = [];

      for (const queue of queues) {
        this.evaluateQueueSnapshot(queue, pendingAlerts, pendingRecoveries);
      }

      await this.flushAlerts(pendingAlerts);
      await this.flushRecoveries(pendingRecoveries);
    } catch (error) {
      const axiosError = error as AxiosError;
      this.logger.warn(`RabbitMQ queue monitor failed: ${axiosError.message}`);
    } finally {
      this.running = false;
    }
  }

  private async collectQueues(): Promise<RabbitQueueResponse[]> {
    const configuredQueues = this.configuredQueues();
    if (!configuredQueues.length) {
      return this.fetchQueues();
    }

    const results = await Promise.all(
      configuredQueues.map(async (queueName) => {
        try {
          return await this.fetchQueue(queueName);
        } catch (error) {
          const axiosError = error as AxiosError;
          if (axiosError.response?.status === 404) {
            this.logger.warn(`RabbitMQ queue not found queue=${queueName}`);
            return null;
          }
          this.logger.warn(
            `RabbitMQ queue monitor failed queue=${queueName}: ${axiosError.message}`,
          );
          return null;
        }
      }),
    );

    return results.filter((queue): queue is RabbitQueueResponse => queue !== null);
  }

  private evaluateQueueSnapshot(
    queue: RabbitQueueResponse,
    pendingAlerts: PendingAlert[],
    pendingRecoveries: PendingRecovery[],
  ): void {
    const alertKind = this.alertKind(queue);
    if (alertKind) {
      const alertKey = this.alertKey(queue.name, alertKind);
      this.clearOtherBreachStreaks(queue.name, alertKey);

      const streak = (this.breachStreakByKey.get(alertKey) ?? 0) + 1;
      this.breachStreakByKey.set(alertKey, streak);

      const requiredStreak = this.requiredBreachStreakFor(alertKind);
      if (streak < requiredStreak) {
        this.logger.warn(
          `RabbitMQ queue breach pending streak=${streak}/${requiredStreak} kind=${alertKind} queue=${queue.name} messages=${queue.messages} consumers=${queue.consumers}`,
        );
        return;
      }

      if (this.shouldSuppressUnchangedDlq(alertKey, alertKind, queue.messages)) {
        this.logger.debug(
          `RabbitMQ DLQ alert suppressed (count unchanged) queue=${queue.name} messages=${queue.messages}`,
        );
        return;
      }

      const now = Date.now();
      const lastAlertAt = this.lastAlertAtByQueue.get(alertKey);
      if (lastAlertAt !== undefined && now - lastAlertAt < this.alertCooldownMsFor(alertKind)) {
        this.logger.warn(
          `RabbitMQ alert suppressed by cooldown kind=${alertKind} queue=${queue.name} messages=${queue.messages}`,
        );
        return;
      }

      this.logger.warn(
        `RabbitMQ queue risk detected kind=${alertKind} queue=${queue.name} messages=${queue.messages} consumers=${queue.consumers} threshold=${this.alertThresholdFor(alertKind)}`,
      );
      pendingAlerts.push({ queue, alertKind, alertKey });
      return;
    }

    this.clearBreachStreaks(queue.name);

    const activeAlertKeys = this.activeAlertKeys(queue.name);
    if (activeAlertKeys.length && this.isRecovered(queue, activeAlertKeys)) {
      const recoveredKind = this.alertKindFromKey(activeAlertKeys[0]) ?? 'backlog';
      pendingRecoveries.push({ queue, alertKind: recoveredKind, activeAlertKeys });
    }
  }

  private async flushAlerts(pendingAlerts: PendingAlert[]): Promise<void> {
    if (!pendingAlerts.length) {
      return;
    }

    const text =
      pendingAlerts.length === 1
        ? this.formatQueueAlert(pendingAlerts[0].queue, 'backlog', pendingAlerts[0].alertKind)
        : formatQueueMonitorDigest({
            items: pendingAlerts.map(({ queue, alertKind }) => ({
              queue,
              alertKind,
              threshold: this.alertThresholdFor(alertKind),
            })),
            state: 'backlog',
            vhost: this.vhost(),
            managementUrl: this.managementUrl(),
          });

    const sent = await this.sendTelegramMessage(text);
    if (!sent) {
      return;
    }

    const now = Date.now();
    for (const { queue, alertKind, alertKey } of pendingAlerts) {
      this.lastAlertAtByQueue.set(alertKey, now);
      this.lastAlertedCountByKey.set(alertKey, queue.messages);
      this.activeAlerts.add(alertKey);
      this.logger.log(`RabbitMQ alert sent to Telegram kind=${alertKind} queue=${queue.name}`);
    }
  }

  private async flushRecoveries(pendingRecoveries: PendingRecovery[]): Promise<void> {
    if (!pendingRecoveries.length) {
      return;
    }

    const text =
      pendingRecoveries.length === 1
        ? this.formatQueueAlert(
            pendingRecoveries[0].queue,
            'recovered',
            pendingRecoveries[0].alertKind,
          )
        : formatQueueMonitorDigest({
            items: pendingRecoveries.map(({ queue, alertKind }) => ({
              queue,
              alertKind,
              threshold: this.alertThresholdFor(alertKind),
            })),
            state: 'recovered',
            vhost: this.vhost(),
            managementUrl: this.managementUrl(),
          });

    const sent = await this.sendTelegramMessage(text);
    if (!sent) {
      return;
    }

    for (const { queue, activeAlertKeys } of pendingRecoveries) {
      for (const key of activeAlertKeys) {
        this.activeAlerts.delete(key);
        this.lastAlertedCountByKey.delete(key);
      }
      this.logger.log(`RabbitMQ recovery sent to Telegram queue=${queue.name}`);
    }
  }

  private formatQueueAlert(
    queue: RabbitQueueResponse,
    state: QueueAlertState,
    alertKind: QueueAlertKind,
  ): string {
    return formatQueueMonitorAlert({
      queue,
      state,
      threshold: this.alertThresholdFor(alertKind),
      intervalMs: this.intervalMs(),
      cooldownMs: this.alertCooldownMsFor(alertKind),
      vhost: this.vhost(),
      managementUrl: this.managementUrl(),
      extraNote: this.alertNote(queue, alertKind),
    });
  }

  private async fetchQueue(queueName: string): Promise<RabbitQueueResponse> {
    const url = `${this.managementUrl()}/api/queues/${encodeURIComponent(
      this.vhost(),
    )}/${encodeURIComponent(queueName)}`;
    const response = await firstValueFrom(
      this.httpService.get<RabbitQueueResponse>(url, {
        timeout: 5000,
        headers: this.managementAuthHeaders(),
      }),
    );
    return response.data;
  }

  private async fetchQueues(): Promise<RabbitQueueResponse[]> {
    const url = `${this.managementUrl()}/api/queues/${encodeURIComponent(this.vhost())}`;
    const response = await firstValueFrom(
      this.httpService.get<RabbitQueueResponse[]>(url, {
        timeout: 5000,
        headers: this.managementAuthHeaders(),
      }),
    );
    return response.data;
  }

  private async sendTelegramMessage(text: string): Promise<boolean> {
    const botToken = this.telegramBotToken();
    const chatId = this.telegramChatId();
    if (!botToken || !chatId) {
      this.logger.warn('Telegram alert skipped because bot token or chat id is missing');
      return false;
    }

    return firstValueFrom(
      this.httpService.post(
        `https://api.telegram.org/bot${botToken}/sendMessage`,
        {
          chat_id: chatId,
          text,
          disable_web_page_preview: true,
        },
        { timeout: 5000 },
      ),
    )
      .then(() => true)
      .catch((error: unknown) => {
        const axiosError = error as AxiosError<{ description?: string }>;
        this.logger.warn(
          `Telegram alert failed: ${axiosError.response?.data?.description ?? axiosError.message}`,
        );
        return false;
      });
  }

  private isEnabled(): boolean {
    if (!this.configService.get<boolean>('notificationService.queueMonitor.enabled', false)) {
      return false;
    }
    if (!this.telegramBotToken() || !this.telegramChatId()) {
      this.logger.warn('Queue monitor is enabled but Telegram config is missing');
      return false;
    }
    return true;
  }

  private configuredQueues(): string[] {
    const configured = this.configService.get<string[] | undefined>(
      'notificationService.queueMonitor.queues',
    );
    if (!configured?.length) {
      return [];
    }

    const queues = [...configured];
    const testQueue = this.configService.get<string>(
      'notificationService.queueMonitor.testQueue',
      'queue-monitor.test-backlog',
    );
    const includeTestQueue = this.configService.get<boolean>(
      'notificationService.queueMonitor.includeTestQueue',
      true,
    );

    if (includeTestQueue) {
      queues.push(testQueue);
    }

    return [...new Set(queues)];
  }

  private alertKind(queue: RabbitQueueResponse): QueueAlertKind | null {
    if (this.hasDeadLetterBacklog(queue)) {
      return 'dlq';
    }
    if (this.hasNoConsumerRisk(queue)) {
      return 'no-consumer';
    }
    if (queue.messages >= this.alertThreshold()) {
      return 'backlog';
    }
    return null;
  }

  private hasDeadLetterBacklog(queue: RabbitQueueResponse): boolean {
    return queue.name.endsWith('.dlq') && queue.messages >= this.dlqAlertThreshold();
  }

  private hasNoConsumerRisk(queue: RabbitQueueResponse): boolean {
    return (
      !queue.name.endsWith('.dlq') &&
      !queue.name.endsWith('.retry') &&
      queue.messages >= this.noConsumerAlertThreshold() &&
      queue.consumers === 0
    );
  }

  private shouldSuppressUnchangedDlq(
    alertKey: string,
    alertKind: QueueAlertKind,
    currentMessages: number,
  ): boolean {
    if (alertKind !== 'dlq' || !this.activeAlerts.has(alertKey)) {
      return false;
    }
    const previousCount = this.lastAlertedCountByKey.get(alertKey) ?? 0;
    return currentMessages <= previousCount;
  }

  private isRecovered(queue: RabbitQueueResponse, activeAlertKeys: string[]): boolean {
    return activeAlertKeys.every((key) => {
      const kind = this.alertKindFromKey(key);
      if (kind === 'dlq') {
        return queue.messages < this.dlqAlertThreshold();
      }
      if (kind === 'no-consumer') {
        return (
          queue.consumers > 0 ||
          queue.messages <= this.recoveryCutoff(this.noConsumerAlertThreshold())
        );
      }
      return queue.messages <= this.recoveryCutoff(this.alertThreshold());
    });
  }

  private recoveryCutoff(threshold: number): number {
    return Math.floor(threshold * this.recoveryRatio());
  }

  private requiredBreachStreakFor(alertKind: QueueAlertKind): number {
    if (alertKind === 'dlq') {
      return 1;
    }
    return this.consecutiveBreaches();
  }

  private clearBreachStreaks(queueName: string): void {
    for (const key of this.breachStreakByKey.keys()) {
      if (key.endsWith(`:${queueName}`)) {
        this.breachStreakByKey.delete(key);
      }
    }
  }

  private clearOtherBreachStreaks(queueName: string, keepKey: string): void {
    for (const key of this.breachStreakByKey.keys()) {
      if (key.endsWith(`:${queueName}`) && key !== keepKey) {
        this.breachStreakByKey.delete(key);
      }
    }
  }

  private alertNote(queue: RabbitQueueResponse, alertKind: QueueAlertKind): string | undefined {
    if (alertKind === 'dlq') {
      return 'DLQ has failed events. Inspect payloads and decide whether to fix/reprocess manually.';
    }
    if (alertKind === 'no-consumer') {
      return 'Queue has waiting messages but no active consumer. Check whether the owning service is running.';
    }
    return undefined;
  }

  private alertKey(queueName: string, alertKind: QueueAlertKind): string {
    return `${alertKind}:${queueName}`;
  }

  private activeAlertKeys(queueName: string): string[] {
    return [...this.activeAlerts].filter((key) => key.endsWith(`:${queueName}`));
  }

  private alertKindFromKey(key: string): QueueAlertKind | null {
    const [kind] = key.split(':');
    return kind === 'backlog' || kind === 'dlq' || kind === 'no-consumer' ? kind : null;
  }

  private startupQueueDescription(): string {
    const configuredQueues = this.configuredQueues();
    return configuredQueues.length ? configuredQueues.join(',') : 'all RabbitMQ queues in vhost';
  }

  private intervalMs(): number {
    return this.configService.get<number>('notificationService.queueMonitor.intervalMs', 60000);
  }

  private alertThreshold(): number {
    return this.configService.get<number>('notificationService.queueMonitor.alertThreshold', 100);
  }

  private alertCooldownMs(): number {
    return this.configService.get<number>(
      'notificationService.queueMonitor.alertCooldownMs',
      900000,
    );
  }

  private dlqAlertThreshold(): number {
    return this.configService.get<number>('notificationService.queueMonitor.dlqAlertThreshold', 1);
  }

  private dlqAlertCooldownMs(): number {
    return this.configService.get<number>(
      'notificationService.queueMonitor.dlqAlertCooldownMs',
      1800000,
    );
  }

  private noConsumerAlertThreshold(): number {
    return this.configService.get<number>(
      'notificationService.queueMonitor.noConsumerAlertThreshold',
      10,
    );
  }

  private noConsumerAlertCooldownMs(): number {
    return this.configService.get<number>(
      'notificationService.queueMonitor.noConsumerAlertCooldownMs',
      600000,
    );
  }

  private consecutiveBreaches(): number {
    const value = this.configService.get<number>(
      'notificationService.queueMonitor.consecutiveBreaches',
      2,
    );
    return Number.isFinite(value) && value >= 1 ? Math.floor(value) : 2;
  }

  private recoveryRatio(): number {
    const value = this.configService.get<number>(
      'notificationService.queueMonitor.recoveryRatio',
      0.8,
    );
    return Number.isFinite(value) && value >= 0.1 && value <= 1 ? value : 0.8;
  }

  private alertThresholdFor(alertKind: QueueAlertKind): number {
    if (alertKind === 'dlq') {
      return this.dlqAlertThreshold();
    }
    if (alertKind === 'no-consumer') {
      return this.noConsumerAlertThreshold();
    }
    return this.alertThreshold();
  }

  private alertCooldownMsFor(alertKind: QueueAlertKind): number {
    if (alertKind === 'dlq') {
      return this.dlqAlertCooldownMs();
    }
    if (alertKind === 'no-consumer') {
      return this.noConsumerAlertCooldownMs();
    }
    return this.alertCooldownMs();
  }

  private managementUrl(): string {
    return this.configService.get<string>(
      'notificationService.queueMonitor.rabbitManagementUrl',
      'http://localhost:15672',
    );
  }

  private vhost(): string {
    return this.configService.get<string>(
      'notificationService.queueMonitor.rabbitManagementVhost',
      '/',
    );
  }

  private managementUser(): string {
    return this.configService.get<string>(
      'notificationService.queueMonitor.rabbitManagementUser',
      'nexhire',
    );
  }

  private managementPass(): string {
    return this.configService.get<string>(
      'notificationService.queueMonitor.rabbitManagementPass',
      'nexhire',
    );
  }

  private managementAuthHeaders(): { Authorization: string } {
    return {
      Authorization: `Basic ${Buffer.from(
        `${this.managementUser()}:${this.managementPass()}`,
      ).toString('base64')}`,
    };
  }

  private telegramBotToken(): string | undefined {
    return this.configService.get<string | undefined>(
      'notificationService.queueMonitor.telegramBotToken',
    );
  }

  private telegramChatId(): string | undefined {
    return this.configService.get<string | undefined>(
      'notificationService.queueMonitor.telegramChatId',
    );
  }
}
