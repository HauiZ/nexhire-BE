import { Injectable } from '@nestjs/common';
import { enqueueDomainEvent } from '@nexhire/infra';
import { createEventEnvelope, EVENTS, ParsedResume } from '@nexhire/shared';
import { EntityManager } from 'typeorm';

export interface CvParsedPayload {
  parseRequestId: string;
  candidateId: string;
  candidateUserId: string;
  candidateCvId: string;
  documentId: string;
  context: string;
  normalizedPayload: ParsedResume;
  parsedAt: string;
}

export interface CvParseFailedPayload {
  parseRequestId?: string;
  candidateId: string;
  candidateUserId: string;
  candidateCvId: string;
  documentId: string;
  context: string;
  errorMessage: string;
  failedAt: string;
}

@Injectable()
export class CvParseEventPublisher {
  async publishCvParsed(payload: CvParsedPayload, manager: EntityManager): Promise<void> {
    await this.enqueue(manager, EVENTS.CV_PARSED, payload);
  }

  async publishCvParseFailed(payload: CvParseFailedPayload, manager: EntityManager): Promise<void> {
    await this.enqueue(manager, EVENTS.CV_PARSE_FAILED, payload);
  }

  private async enqueue(
    manager: EntityManager,
    routingKey: string,
    payload: unknown,
  ): Promise<void> {
    await enqueueDomainEvent(
      manager,
      routingKey,
      createEventEnvelope({ eventType: routingKey, producer: 'cv-parsing-service', data: payload }),
    );
  }
}
