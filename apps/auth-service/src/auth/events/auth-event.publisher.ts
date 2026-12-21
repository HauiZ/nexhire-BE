import { Injectable } from '@nestjs/common';
import { enqueueDomainEvent } from '@nexhire/infra';
import { EVENTS } from '@nexhire/shared';
import { EntityManager } from 'typeorm';
import { AuthEmailEvent, AuthEmailOutbox } from './auth-email-outbox.service';

@Injectable()
export class AuthEventPublisher {
  constructor(private readonly emailOutbox: AuthEmailOutbox) {}

  async publishVerificationEmailRequested(
    payload: AuthEmailEvent,
    manager: EntityManager,
  ): Promise<void> {
    await this.enqueue(manager, EVENTS.AUTH_EMAIL_VERIFICATION_REQUESTED, payload);
  }

  async publishPasswordResetRequested(
    payload: AuthEmailEvent,
    manager: EntityManager,
  ): Promise<void> {
    await this.enqueue(manager, EVENTS.AUTH_PASSWORD_RESET_REQUESTED, payload);
  }

  private async enqueue(
    manager: EntityManager,
    routingKey: string,
    payload: AuthEmailEvent,
  ): Promise<void> {
    await enqueueDomainEvent(manager, routingKey, this.emailOutbox.protect(routingKey, payload), {
      expiresAt: new Date(payload.expiresAt),
    });
  }
}
