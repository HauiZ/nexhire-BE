import { Injectable } from '@nestjs/common';
import { enqueueDomainEvent } from '@nexhire/infra';
import { EVENTS, UserLanguage } from '@nexhire/shared';
import { EntityManager } from 'typeorm';

@Injectable()
export class CandidateEventPublisher {
  async publishProfileSnapshotChanged(
    payload: {
      candidateId: string;
      candidateUserId: string;
      fullName: string | null;
      email: string | null;
      phone: string | null;
      avatarDocumentId: string | null;
      language: UserLanguage;
      changedAt: string;
    },
    manager: EntityManager,
  ): Promise<void> {
    await enqueueDomainEvent(manager, EVENTS.CANDIDATE_PROFILE_SNAPSHOT_CHANGED, payload);
  }
}
