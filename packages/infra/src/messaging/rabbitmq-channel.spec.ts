import { EventEmitter } from 'node:events';
import { AmqpConnectionManager } from 'amqp-connection-manager';
import { createRabbitMqChannel } from './rabbitmq-channel';

describe('createRabbitMqChannel', () => {
  it('handles the channel error emitted when the broker closes during setup', () => {
    const channel = new EventEmitter();
    const logger = { warn: jest.fn() };
    const connection = {
      createChannel: jest.fn().mockReturnValue(channel),
    } as unknown as AmqpConnectionManager;

    expect(createRabbitMqChannel(connection, logger, {})).toBe(channel);
    channel.emit('error', new Error('Channel ended, no reply will be forthcoming'));

    expect(logger.warn).toHaveBeenCalledWith(
      'RabbitMQ channel error: Channel ended, no reply will be forthcoming',
    );
  });
});
