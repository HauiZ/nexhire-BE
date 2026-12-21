import { Injectable } from '@nestjs/common';
import { enqueueDomainEvent } from '@nexhire/infra';
import { EVENTS, JobExperienceLevel } from '@nexhire/shared';
import { EntityManager } from 'typeorm';

export interface FollowedCompanyJobPublishedPayload {
  jobId: string;
  jobTitle: string;
  companyId: string;
  companyName: string | null;
  companyLogoUrl: string | null;
  companyLogoDocumentId: string | null;
  experienceLevel: JobExperienceLevel;
  location: string;
  salaryMin: number | null;
  salaryMax: number | null;
  salaryCurrency: string;
  isSalaryVisible: boolean;
  publishedAt?: string | null;
  candidateUserIds: string[];
}

@Injectable()
export class FollowedCompanyEventPublisher {
  async publishJobPublished(
    payload: FollowedCompanyJobPublishedPayload,
    manager: EntityManager,
  ): Promise<void> {
    await enqueueDomainEvent(manager, EVENTS.COMPANY_FOLLOWED_JOB_PUBLISHED, payload, {
      dedupeKey: `followed-job:${payload.jobId}:${payload.publishedAt ?? 'unknown'}`,
    });
  }
}
