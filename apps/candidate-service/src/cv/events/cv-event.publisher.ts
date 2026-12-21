import { Injectable } from '@nestjs/common';
import { enqueueDomainEvent } from '@nexhire/infra';
import { createEventEnvelope, EVENTS } from '@nexhire/shared';
import { EntityManager } from 'typeorm';

export interface CvUploadedPayload {
  candidateId: string;
  candidateUserId: string;
  candidateCvId: string;
  documentId: string;
  context: 'PROFILE_UPDATE' | 'MATCHING_APPLICATION';
  uploadedAt: string;
}

@Injectable()
export class CvEventPublisher {
  async publishCvUploaded(payload: CvUploadedPayload, manager: EntityManager): Promise<void> {
    await enqueueDomainEvent(
      manager,
      EVENTS.CV_UPLOADED,
      createEventEnvelope({
        eventType: EVENTS.CV_UPLOADED,
        producer: 'candidate-service',
        data: payload,
      }),
    );
  }
}
