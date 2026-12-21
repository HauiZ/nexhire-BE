import { Injectable } from '@nestjs/common';
import { enqueueDomainEvent } from '@nexhire/infra';
import { ApplicationStage, EVENTS } from '@nexhire/shared';
import { EntityManager } from 'typeorm';

@Injectable()
export class ApplicationEventPublisher {
  async publishApplicationSubmitted(
    payload: {
      applicationId: string;
      jobId: string;
      jobTitle: string;
      candidateId: string;
      candidateUserId: string;
      candidateCvId: string;
      cvDocumentId: string;
      candidateFullName: string | null;
      candidateAvatarDocumentId: string | null;
      companyId: string;
      companyName: string | null;
      companyLogoUrl: string | null;
      companyLogoDocumentId: string | null;
      submittedAt: string;
    },
    manager: EntityManager,
  ): Promise<void> {
    await enqueueDomainEvent(manager, EVENTS.APPLICATION_SUBMITTED, payload);
  }

  async publishApplicationStageChanged(
    payload: {
      applicationId: string;
      jobId: string;
      jobTitle: string;
      companyId: string;
      companyName: string | null;
      companyLogoUrl: string | null;
      companyLogoDocumentId: string | null;
      candidateId: string;
      candidateUserId: string;
      candidateFullName: string | null;
      candidateAvatarDocumentId: string | null;
      previousStatus: ApplicationStage;
      status: ApplicationStage;
      note: string | null;
      changedAt: string;
    },
    manager: EntityManager,
  ): Promise<void> {
    await enqueueDomainEvent(manager, EVENTS.APPLICATION_STAGE_CHANGED, payload);
  }

  async publishApplicationCvViewed(
    payload: {
      applicationId: string;
      jobId: string;
      jobTitle: string;
      companyId: string;
      companyName: string | null;
      companyLogoUrl: string | null;
      companyLogoDocumentId: string | null;
      candidateId: string;
      candidateUserId: string;
      candidateFullName: string | null;
      candidateAvatarDocumentId: string | null;
      viewedByUserId: string;
      viewedAt: string;
    },
    manager: EntityManager,
  ): Promise<void> {
    await enqueueDomainEvent(manager, EVENTS.APPLICATION_CV_VIEWED, payload);
  }
}
