import { Injectable } from '@nestjs/common';
import { enqueueDomainEvent } from '@nexhire/infra';
import { EVENTS, UserRole } from '@nexhire/shared';
import { EntityManager } from 'typeorm';
import { UserStatus } from '../../auth/entities/auth.enum';

@Injectable()
export class AdminUserEventPublisher {
  async publishUserLifecycleChanged(
    payload: {
      userId: string;
      email: string;
      fullName: string | null;
      roles: UserRole[];
      previousStatus: UserStatus;
      status: UserStatus;
      reason: string | null;
      changedByUserId: string;
      changedAt: string;
    },
    manager: EntityManager,
  ): Promise<void> {
    await enqueueDomainEvent(manager, EVENTS.USER_LIFECYCLE_CHANGED, payload);
  }
}
