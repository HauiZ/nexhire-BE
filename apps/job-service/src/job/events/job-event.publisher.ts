import { Injectable } from '@nestjs/common';
import { enqueueDomainEvent } from '@nexhire/infra';
import { EVENTS, JobModerationRiskLevel, JobReviewDecision } from '@nexhire/shared';
import { JobRevisionStatus, JobStatus } from '@nexhire/shared';
import { EntityManager } from 'typeorm';
import { JobModerationTargetType } from '../entities/job.enum';

export interface JobReviewTrustSignalPayload {
  companyId: string;
  jobId: string;
  targetType: JobModerationTargetType;
  targetId: string;
  decision: JobReviewDecision;
  riskLevel: JobModerationRiskLevel | null;
  riskScore: number | null;
  reviewedAt?: string;
}

@Injectable()
export class JobEventPublisher {
  async publishJobPublished(
    payload: {
      jobId: string;
      companyId: string;
      version: number;
      publishedAt?: string;
    },
    manager: EntityManager,
  ): Promise<void> {
    await enqueueDomainEvent(manager, EVENTS.JOB_PUBLISHED, payload);
  }

  async publishJobReviewRequired(
    payload: {
      jobId: string;
      companyId: string;
      companyName: string | null;
      title: string;
      status: JobStatus;
      version: number;
      riskScore: number | null;
      riskLevel: JobModerationRiskLevel | null;
      submittedAt?: string;
    },
    manager: EntityManager,
  ): Promise<void> {
    await enqueueDomainEvent(manager, EVENTS.JOB_REVIEW_REQUIRED, payload);
  }

  async publishJobRevisionReviewRequired(
    payload: {
      jobId: string;
      companyId: string;
      title: string;
      revisionId: string;
      status: JobRevisionStatus;
      riskScore: number | null;
      riskLevel: JobModerationRiskLevel | null;
      submittedAt?: string;
    },
    manager: EntityManager,
  ): Promise<void> {
    await enqueueDomainEvent(manager, EVENTS.JOB_REVISION_REVIEW_REQUIRED, payload);
  }

  async publishJobReviewResultChanged(
    payload: {
      jobId: string;
      companyId: string;
      companyName: string | null;
      title: string;
      status: JobStatus;
      decision: JobReviewDecision;
      reason: string | null;
      reviewedByUserId: string | null;
      reviewedAt?: string;
      publishedAt?: string | null;
    },
    manager: EntityManager,
  ): Promise<void> {
    await enqueueDomainEvent(manager, EVENTS.JOB_REVIEW_RESULT_CHANGED, payload);
  }

  async publishJobRevisionReviewResultChanged(
    payload: {
      jobId: string;
      companyId: string;
      title: string;
      revisionId: string;
      status: JobRevisionStatus;
      decision: JobReviewDecision;
      reason: string | null;
      reviewedByUserId: string | null;
      reviewedAt?: string;
    },
    manager: EntityManager,
  ): Promise<void> {
    await enqueueDomainEvent(manager, EVENTS.JOB_REVISION_REVIEW_RESULT_CHANGED, payload);
  }

  async publishRevisionApproved(
    payload: { jobId: string; companyId: string; revisionId: string; approvedAt?: string },
    manager: EntityManager,
  ): Promise<void> {
    await enqueueDomainEvent(manager, EVENTS.JOB_REVISION_APPROVED, payload);
  }

  async publishJobUnpublished(
    payload: {
      jobId: string;
      companyId: string;
      reason: string | null;
      unpublishedAt?: string;
    },
    manager: EntityManager,
  ): Promise<void> {
    await enqueueDomainEvent(manager, EVENTS.JOB_UNPUBLISHED, payload);
  }

  async publishJobClosed(
    payload: {
      jobId: string;
      companyId: string;
      reason: string | null;
      closedAt?: string;
    },
    manager: EntityManager,
  ): Promise<void> {
    await enqueueDomainEvent(manager, EVENTS.JOB_CLOSED, payload);
  }

  async publishReviewTrustSignal(
    payload: JobReviewTrustSignalPayload,
    manager: EntityManager,
  ): Promise<void> {
    await enqueueDomainEvent(manager, EVENTS.JOB_REVIEW_TRUST_SIGNAL, payload);
  }
}
