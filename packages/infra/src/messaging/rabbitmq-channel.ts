import { AmqpConnectionManager, ChannelWrapper, CreateChannelOpts } from 'amqp-connection-manager';

export function createRabbitMqChannel(
  connection: AmqpConnectionManager,
  logger: { warn(message: string): void },
  options: CreateChannelOpts,
): ChannelWrapper {
  const channel = connection.createChannel(options);
  // The wrapper can emit during declaration when the broker goes away.
  // The connection manager runs setup again after reconnecting.
  channel.on('error', (error: Error) => logger.warn(`RabbitMQ channel error: ${error.message}`));
  return channel;
}
