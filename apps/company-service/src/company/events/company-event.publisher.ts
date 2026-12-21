import { Injectable } from '@nestjs/common';
import { enqueueDomainEvent } from '@nexhire/infra';
import { EVENTS } from '@nexhire/shared';
import { EntityManager } from 'typeorm';
import { CompanyPostingSnapshotDto } from '../dto/company-posting-snapshot.dto';

@Injectable()
export class CompanyEventPublisher {
  async publishPostingSnapshotChanged(
    payload: CompanyPostingSnapshotDto,
    manager: EntityManager,
  ): Promise<void> {
    await enqueueDomainEvent(manager, EVENTS.COMPANY_POSTING_SNAPSHOT_CHANGED, payload);
  }

  async publishCompanyReviewRequired(
    payload: CompanyPostingSnapshotDto,
    manager: EntityManager,
  ): Promise<void> {
    await enqueueDomainEvent(manager, EVENTS.COMPANY_REVIEW_REQUIRED, payload);
  }
}
