import { acceptSnapshot } from '@nexhire/infra';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
  ApplicationProgressStep,
  ApplicationStage,
  AuthUser,
  ERROR_CODES,
  ParsedResume,
  MatchHrReview,
  UserRole,
  isUnavailableMatchScore,
} from '@nexhire/shared';
import { Brackets, EntityManager, In, Repository } from 'typeorm';
import {
  ApplicationInternalClientService,
  CandidateMatchingSnapshot,
  MatchRequestSnapshot,
} from './application-internal-client.service';
import {
  CreateApplicationDto,
  UpdateApplicationMatchSnapshotDto,
  UpdateApplicationStageDto,
} from './dto/application-input.dto';
import {
  CandidateApplicationQueryDto,
  RecruiterApplicationQueryDto,
  RecruiterApplicationSortBy,
  RecruiterCandidateQueryDto,
  RecruiterCandidateSortBy,
  RecruiterApplicationStatsQueryDto,
  SortOrder,
} from './dto/application-query.dto';
import {
  ApplicationCvDownloadDto,
  ApplicationProgressDto,
  ApplicationProgressEventDto,
  ApplicationResponseDto,
  ApplicationMatchingStatusDto,
  RecruiterApplicationDailyStatsDto,
  RecruiterApplicationStatsDto,
  RecruiterApplicationStatusCountsDto,
  RecruiterCandidateDetailDto,
  RecruiterCandidateListItemDto,
  RecruiterCandidateSkillDto,
} from './dto/application-response.dto';
import { CvDocumentRetentionResponseDto } from './dto/cv-document-retention.dto';
import { Application } from './entities/application.entity';
import { ApplicationMatchLevel } from './entities/application.entity';
import {
  ApplicationProgressActorType,
  ApplicationProgressEvent,
} from './entities/application-progress-event.entity';
import { ApplicationEventPublisher } from './events/application-event.publisher';
import {
  validateAi2Pool,
  ai2PoolUnavailable,
  ai2SourceFreshness,
  ai2PlanBindingReason,
  AI2_MODEL_VERSION,
  AI2_UNAVAILABLE_REASONS,
} from './ai2-pool';

interface RecruiterCandidateRawRow {
  candidateId: string;
  candidateUserId: string;
  fullName: string | null;
  email: string | null;
  phone: string | null;
  avatarDocumentId: string | null;
  latestApplicationId: string;
  latestJobId: string;
  latestJobTitle: string;
  latestStatus: ApplicationStage;
  applicationCount: number | string;
  lastAppliedAt: Date | string;
  bestMatchScore: number | string | null;
  bestMatchLevel: ApplicationMatchLevel | null;
  bestMatchedApplicationId: string | null;
  bestMatchedJobId: string | null;
  bestMatchedJobTitle: string | null;
}

@Injectable()
export class ApplicationService {
  private readonly logger = new Logger(ApplicationService.name);
  private readonly activeStatuses = [ApplicationStage.SUBMITTED, ApplicationStage.OFFERED];

  constructor(
    private readonly internalClient: ApplicationInternalClientService,
    private readonly applicationEventPublisher: ApplicationEventPublisher,
    @InjectRepository(Application)
    private readonly applicationRepo: Repository<Application>,
    @InjectRepository(ApplicationProgressEvent)
    private readonly progressEventRepo: Repository<ApplicationProgressEvent>,
  ) {}

  async listCompanyCandidates(user: AuthUser, query: RecruiterCandidateQueryDto) {
    this.assertRecruiter(user);
    this.assertScoreQueryUnavailable(query);
    const companyId = user.companyId!;
    const { whereSql, params } = this.buildCompanyCandidateWhere(companyId, query);
    const totalRows = await this.applicationRepo.query(
      `SELECT COUNT(DISTINCT "candidate_id")::int AS "total" FROM "applications" WHERE ${whereSql}`,
      params,
    );
    const total = Number(totalRows[0]?.total ?? 0);

    const sortSql = this.companyCandidateSortSql(query.sortBy, query.sortOrder);
    const rows = (await this.applicationRepo.query(
      `
        WITH filtered AS (
          SELECT *
          FROM "applications"
          WHERE ${whereSql}
        ),
        ranked_latest AS (
          SELECT
            *,
            ROW_NUMBER() OVER (
              PARTITION BY "candidate_id"
              ORDER BY "submitted_at" DESC, "created_at" DESC, "id" ASC
            ) AS "latest_rank"
          FROM filtered
        ),
        grouped AS (
          SELECT
            "candidate_id",
            COUNT(*)::int AS "applicationCount",
            MAX("submitted_at") AS "lastAppliedAt"
          FROM filtered
          GROUP BY "candidate_id"
        )
        SELECT
          latest."candidate_id" AS "candidateId",
          latest."candidate_user_id" AS "candidateUserId",
          latest."candidate_full_name" AS "fullName",
          latest."candidate_email" AS "email",
          latest."candidate_phone" AS "phone",
          latest."candidate_avatar_document_id" AS "avatarDocumentId",
          latest."id" AS "latestApplicationId",
          latest."job_id" AS "latestJobId",
          latest."job_title" AS "latestJobTitle",
          latest."status" AS "latestStatus",
          grouped."applicationCount",
          grouped."lastAppliedAt",
          NULL AS "bestMatchScore",
          NULL AS "bestMatchLevel",
          NULL AS "bestMatchedApplicationId",
          NULL AS "bestMatchedJobId",
          NULL AS "bestMatchedJobTitle"
        FROM ranked_latest latest
        INNER JOIN grouped ON grouped."candidate_id" = latest."candidate_id"
        WHERE latest."latest_rank" = 1
        ORDER BY ${sortSql}
        LIMIT $${params.length + 1}
        OFFSET $${params.length + 2}
      `,
      [...params, query.limit, query.skip],
    )) as RecruiterCandidateRawRow[];

    return this.paginate(
      await Promise.all(rows.map((row) => this.mapRecruiterCandidateRow(row))),
      query.page,
      query.limit,
      total,
    );
  }

  async getCompanyCandidate(
    user: AuthUser,
    candidateId: string,
  ): Promise<RecruiterCandidateDetailDto> {
    this.assertRecruiter(user);
    const companyId = user.companyId!;
    const applications = await this.applicationRepo.find({
      where: { companyId, candidateId },
      order: { submittedAt: 'DESC', createdAt: 'DESC' },
    });
    if (applications.length === 0) {
      throw this.notFound();
    }

    const applicationDtos = await Promise.all(
      applications.map((application) => this.mapApplication(application)),
    );
    const latest = applications[0];
    const snapshot = await this.getCandidateSnapshotBestEffort(candidateId);

    return {
      candidateId: latest.candidateId,
      candidateUserId: latest.candidateUserId,
      fullName: latest.candidateFullName,
      email: latest.candidateEmail,
      phone: latest.candidatePhone,
      avatarDocumentId: latest.candidateAvatarDocumentId,
      avatarUrl: await this.resolveAvatarUrl(latest.candidateAvatarDocumentId),
      headline: snapshot?.headline ?? null,
      location: snapshot?.location ?? null,
      skills: this.mapCandidateSkills(snapshot),
      latestApplicationId: latest.id,
      latestJobId: latest.jobId,
      latestJobTitle: latest.jobTitle,
      latestStatus: latest.status,
      applicationCount: applications.length,
      lastAppliedAt: latest.submittedAt,
      bestMatchScore: null,
      bestMatchLevel: null,
      bestMatchedApplicationId: null,
      bestMatchedJobId: null,
      bestMatchedJobTitle: null,
      applications: applicationDtos,
    };
  }

  async create(user: AuthUser, dto: CreateApplicationDto): Promise<ApplicationResponseDto> {
    this.assertCandidate(user);

    const [job, candidate] = await Promise.all([
      this.internalClient.getJobApplicationSnapshot(dto.jobId),
      this.internalClient.getCandidateApplicationSnapshot(user.id, dto.candidateCvId),
    ]);
    const cvDocument = await this.internalClient.getDocumentDownload(candidate.cvDocumentId);

    if (!job.isApplyable) {
      this.logger.warn(`Apply rejected: job not applicable jobId=${job.id} userId=${user.id}`);
      throw new ConflictException({
        code: ERROR_CODES.APPLICATION.JOB_NOT_APPLICABLE,
        message: 'This job is not accepting applications',
      });
    }

    const existing = await this.applicationRepo.findOne({
      where: {
        jobId: job.id,
        candidateUserId: user.id,
        status: In(this.activeStatuses),
      },
    });
    if (existing) {
      this.logger.warn(
        `Apply rejected: duplicate active application applicationId=${existing.id} jobId=${job.id} userId=${user.id}`,
      );
      throw new ConflictException({
        code: ERROR_CODES.APPLICATION.DUPLICATE_ACTIVE_APPLICATION,
        message: 'Candidate already has an active application for this job',
      });
    }

    const now = new Date();
    const application = await this.applicationRepo.manager.transaction(async (manager) => {
      const application = await manager.save(
        this.applicationRepo.create({
          jobId: job.id,
          jobTitle: job.title,
          companyId: job.companyId,
          companyName: job.companyName,
          companyLogoUrl: job.companyLogoUrl,
          companyLogoDocumentId: job.companyLogoDocumentId,
          candidateId: candidate.candidateId,
          candidateUserId: candidate.candidateUserId,
          candidateFullName: candidate.fullName,
          candidateEmail: candidate.email,
          candidatePhone: candidate.phone,
          candidateAvatarDocumentId: candidate.avatarDocumentId,
          candidateCvId: candidate.candidateCvId,
          cvDocumentId: candidate.cvDocumentId,
          cvTitle: candidate.cvTitle,
          cvFileName: cvDocument.fileName,
          cvMimeType: cvDocument.mimeType,
          cvSize: cvDocument.size,
          cvParseStatus: candidate.cvParseStatus,
          coverLetter: dto.coverLetter?.trim() || null,
          status: ApplicationStage.SUBMITTED,
          statusNote: null,
          currentProgressStep: null,
          matchScore: null,
          matchLevel: null,
          autoMatchRequested: true,
          submittedAt: now,
          withdrawnAt: null,
          decidedAt: null,
          cancelledAt: null,
          firstCvReceivedAt: null,
          firstCvViewedAt: null,
        }),
      );
      await this.recordProgressEventOnce(
        application,
        ApplicationProgressStep.CV_SUBMITTED,
        ApplicationProgressActorType.CANDIDATE,
        user.id,
        now,
        null,
        null,
        manager,
      );
      await this.recordProgressEventOnce(
        application,
        ApplicationProgressStep.CV_RECEIVED,
        ApplicationProgressActorType.SYSTEM,
        null,
        now,
        null,
        null,
        manager,
      );

      await this.applicationEventPublisher.publishApplicationSubmitted(
        {
          applicationId: application.id,
          jobId: application.jobId,
          jobTitle: application.jobTitle,
          candidateId: application.candidateId,
          candidateUserId: application.candidateUserId,
          candidateCvId: application.candidateCvId,
          cvDocumentId: application.cvDocumentId,
          candidateFullName: application.candidateFullName,
          candidateAvatarDocumentId: application.candidateAvatarDocumentId,
          companyId: application.companyId,
          companyName: application.companyName,
          companyLogoUrl: application.companyLogoUrl,
          companyLogoDocumentId: application.companyLogoDocumentId,
          submittedAt: application.submittedAt.toISOString(),
        },
        manager,
      );
      return application;
    });
    this.logger.log(
      `Application submitted applicationId=${application.id} jobId=${application.jobId} candidateUserId=${application.candidateUserId}`,
    );
    await this.queueMatchingWhenCvReady(application, dto.parse === true);

    return this.mapApplication(application, {
      includeProgress: true,
      progressEvents: await this.listProgressEvents(application.id),
    });
  }

  async listMine(user: AuthUser, query: CandidateApplicationQueryDto) {
    this.assertCandidate(user);
    const qb = this.applicationRepo
      .createQueryBuilder('application')
      .where('application.candidateUserId = :candidateUserId', { candidateUserId: user.id })
      .orderBy('application.createdAt', 'DESC')
      .skip(query.skip)
      .take(query.limit);

    if (query.status) {
      qb.andWhere('application.status = :status', { status: query.status });
    }

    const [applications, total] = await qb.getManyAndCount();
    const progressEvents = await this.getProgressEventsByApplicationId(
      applications.map((application) => application.id),
    );
    return this.paginate(
      await Promise.all(
        applications.map((application) =>
          this.mapApplication(application, {
            includeProgress: true,
            progressEvents: progressEvents.get(application.id) ?? [],
          }),
        ),
      ),
      query.page,
      query.limit,
      total,
    );
  }

  async getMine(user: AuthUser, id: string): Promise<ApplicationResponseDto> {
    this.assertCandidate(user);
    const application = await this.findMine(user, id);
    return this.mapApplication(application, {
      includeProgress: true,
      progressEvents: await this.listProgressEvents(application.id),
    });
  }

  async listCompany(user: AuthUser, query: RecruiterApplicationQueryDto) {
    this.assertRecruiter(user);
    this.assertScoreQueryUnavailable(query);
    const qb = this.applicationRepo
      .createQueryBuilder('application')
      .where('application.companyId = :companyId', { companyId: user.companyId })
      .skip(query.skip)
      .take(query.limit);

    if (query.jobId) {
      qb.andWhere('application.jobId = :jobId', { jobId: query.jobId });
    }
    if (query.status) {
      qb.andWhere('application.status = :status', { status: query.status });
    }
    if (query.search?.trim()) {
      qb.andWhere(
        new Brackets((where) => {
          where
            .where('application.candidateFullName ILIKE :search', {
              search: `%${query.search!.trim()}%`,
            })
            .orWhere('application.candidateEmail ILIKE :search', {
              search: `%${query.search!.trim()}%`,
            })
            .orWhere('application.jobTitle ILIKE :search', {
              search: `%${query.search!.trim()}%`,
            });
        }),
      );
    }
    const direction = query.sortOrder === SortOrder.ASC ? 'ASC' : 'DESC';
    switch (query.sortBy) {
      case RecruiterApplicationSortBy.UPDATED_AT:
        qb.orderBy('application.updatedAt', direction);
        break;
      case RecruiterApplicationSortBy.SUBMITTED_AT:
      default:
        qb.orderBy('application.submittedAt', direction);
        break;
    }

    const [applications, total] = await qb.getManyAndCount();
    return this.paginate(
      await Promise.all(applications.map((application) => this.mapApplication(application))),
      query.page,
      query.limit,
      total,
    );
  }

  async getCompanyApplication(user: AuthUser, id: string): Promise<ApplicationResponseDto> {
    const application = await this.findCompanyApplication(user, id);
    return this.mapApplication(application);
  }

  async requestCompanyApplicationMatch(user: AuthUser, id: string): Promise<MatchRequestSnapshot> {
    const application = await this.findCompanyApplication(user, id);
    return this.requestMatchWhenCvReady(application, user.id, 'RECRUITER_MANUAL');
  }

  async getCompanyApplicationMatchingStatus(
    user: AuthUser,
    id: string,
  ): Promise<ApplicationMatchingStatusDto | null> {
    const application = await this.findCompanyApplication(user, id);
    const result = await this.internalClient.getLatestApplicationMatchResult(application.id);
    if (!result) return null;
    if (
      result.applicationId !== application.id ||
      result.jobId !== application.jobId ||
      result.candidateId !== application.candidateId ||
      result.candidateCvId !== application.candidateCvId ||
      !isUnavailableMatchScore(result) ||
      !['SUCCEEDED', 'FAILED'].includes(result.status) ||
      typeof result.id !== 'string' ||
      !result.id ||
      (result.matchRequestId !== null &&
        (typeof result.matchRequestId !== 'string' || !result.matchRequestId)) ||
      typeof result.createdAt !== 'string' ||
      !Number.isFinite(Date.parse(result.createdAt))
    ) {
      throw new ServiceUnavailableException('Invalid matching status or application identity');
    }
    return {
      schemaVersion: 'matching-status-v1' as const,
      applicationId: application.id,
      jobId: application.jobId,
      candidateId: application.candidateId,
      candidateCvId: application.candidateCvId,
      resultId: result.id,
      matchRequestId: result.matchRequestId,
      status: result.status,
      createdAt: result.createdAt,
      scoringStatus: 'NOT_AVAILABLE' as const,
    };
  }

  async getCompanyApplicationAi2Pool(user: AuthUser, id: string) {
    const application = await this.findCompanyApplication(user, id);
    if (!this.activeStatuses.includes(application.status))
      throw new ConflictException('Requested application is not eligible for the active AI2 pool');
    return this.rankCompanyJobApplications(user.companyId!, application.jobId, application.id);
  }

  async getCompanyJobApplicationRankings(user: AuthUser, jobId: string) {
    this.assertRecruiter(user);
    const companyId = user.companyId!;
    const job = await this.internalClient.getJobApplicationSnapshot(jobId);
    if (job?.id !== jobId || job.companyId !== companyId) {
      throw new NotFoundException({
        code: ERROR_CODES.JOB.JOB_NOT_FOUND,
        message: 'Job not found',
      });
    }
    return this.rankCompanyJobApplications(companyId, jobId);
  }

  async syncCompanyJobMatching(
    user: AuthUser,
    jobId: string,
  ): Promise<{ triggeredApplicationIds: string[]; totalActive: number }> {
    this.assertRecruiter(user);
    const companyId = user.companyId!;
    const job = await this.internalClient.getJobApplicationSnapshot(jobId);
    if (job?.id !== jobId || job.companyId !== companyId) {
      throw new NotFoundException({
        code: ERROR_CODES.JOB.JOB_NOT_FOUND,
        message: 'Job not found',
      });
    }

    const applications = await this.applicationRepo.find({
      where: {
        jobId,
        companyId,
        status: In(this.activeStatuses),
      },
      order: { id: 'ASC' },
      take: 51,
    });
    if (applications.length > 50) {
      throw new BadRequestException(
        'AI2 pool supports at most 50 active applications for this job',
      );
    }

    const triggeredApplicationIds: string[] = [];
    for (const app of applications) {
      try {
        await this.requestCompanyApplicationMatch(user, app.id);
        triggeredApplicationIds.push(app.id);
      } catch (error) {
        const response = error instanceof HttpException ? error.getResponse() : undefined;
        const upstream =
          response && typeof response === 'object'
            ? this.unwrapErrorBody(response as Record<string, unknown>)
            : undefined;
        this.logger.warn(
          `Sync matching skipped for applicationId=${app.id}: ${error instanceof HttpException ? `HTTP ${error.getStatus()} ` : ''}${upstream?.code ?? (error as Error).message}`,
        );
      }
    }

    return { triggeredApplicationIds, totalActive: applications.length };
  }

  private async rankCompanyJobApplications(companyId: string, jobId: string, anchorId?: string) {
    const applications = await this.applicationRepo.find({
      where: {
        jobId,
        companyId,
        status: In(this.activeStatuses),
      },
      order: { id: 'ASC' },
      take: 51,
    });
    if (applications.length > 50 || (anchorId && !applications.length))
      throw new BadRequestException(
        'AI2 pool supports at most 50 active applications for this job',
      );
    if (anchorId && !applications.some((row) => row.id === anchorId))
      throw new ConflictException('Requested application is no longer in the active AI2 pool');
    if (
      applications.some(
        (row) =>
          row.jobId !== jobId ||
          row.companyId !== companyId ||
          !this.activeStatuses.includes(row.status) ||
          !row.candidateCvId ||
          row.cvParseStatus !== 'PARSED',
      )
    )
      return ai2PoolUnavailable(applications.length, 'RESULTS_NOT_READY');
    if (
      new Set(applications.map((row) => row.id)).size !== applications.length ||
      new Set(applications.map((row) => row.candidateId)).size !== applications.length
    )
      return ai2PoolUnavailable(applications.length, 'DUPLICATE_APPLICATION_OR_CANDIDATE');
    if (applications.length < 2)
      return ai2PoolUnavailable(applications.length, 'NEED_MORE_APPLICATIONS');
    const payload = await this.internalClient.getApplicationAi2Pool(
      jobId,
      applications.map((row) => row.id),
    );
    let current: import('./ai2-demo.types').Ai2CurrentPlan | undefined;
    if ((payload as { status?: unknown })?.status === 'READY') {
      try {
        current = await this.internalClient.getCurrentAi2JobPlan(jobId);
      } catch {
        return ai2PoolUnavailable(applications.length, 'CURRENT_PLAN_UNAVAILABLE');
      }
    }
    return validateAi2Pool(payload, applications, current);
  }

  async getCompanyApplicationAi2Demo(
    user: AuthUser,
    id: string,
  ): Promise<import('./ai2-demo.types').Ai2DemoScore | null> {
    const application = await this.findCompanyApplication(user, id);
    const score = await this.internalClient.getLatestApplicationAi2Demo(application.id);
    if (!score) return null;
    if (
      score.schemaVersion !== 'ai2-demo-score-v1' ||
      score.applicationId !== application.id ||
      score.jobId !== application.jobId ||
      score.candidateId !== application.candidateId ||
      score.candidateCvId !== application.candidateCvId ||
      !['DISABLED', 'UNAVAILABLE', 'READY'].includes(score.status) ||
      score.experimental !== true ||
      score.scoreMeaning !== 'RELATIVE_RANKING_SCORE' ||
      score.rankingPosition !== null ||
      score.automaticallyReject !== false ||
      score.hiringDecision !== null ||
      score.attributionStatus !== 'UNAVAILABLE' ||
      typeof score.resultId !== 'string' ||
      !score.resultId ||
      (score.status === 'READY'
        ? typeof score.score !== 'number' ||
          !Number.isFinite(score.score) ||
          score.modelVersion !== AI2_MODEL_VERSION ||
          !/^[a-f0-9]{64}$/.test(score.jobSnapshotSha256 ?? '') ||
          !/^[a-f0-9]{64}$/.test(score.candidateSnapshotSha256 ?? '') ||
          !/^\d{4}-\d{2}-\d{2}$/.test(score.referenceDate ?? '') ||
          !Number.isFinite(Date.parse(`${score.referenceDate}T00:00:00Z`)) ||
          new Date(`${score.referenceDate}T00:00:00Z`).toISOString().slice(0, 10) !==
            score.referenceDate
        : score.score !== null)
    ) {
      throw new ServiceUnavailableException('AI2 demo identity or score contract mismatch');
    }
    const freshness = ai2SourceFreshness(score);
    let currentReason: string | null =
      score.status === 'READY' && !freshness.currentCvRevalidated
        ? 'CURRENT_CV_NOT_REVALIDATED'
        : null;
    if (score.status === 'READY' && currentReason === null) {
      try {
        currentReason = ai2PlanBindingReason(
          score,
          await this.internalClient.getCurrentAi2JobPlan(application.jobId),
        );
      } catch {
        currentReason = 'CURRENT_PLAN_UNAVAILABLE';
      }
    }
    const ready = score.status === 'READY' && currentReason === null;
    const status = currentReason ? ('UNAVAILABLE' as const) : score.status;
    const reason = currentReason ?? score.reason;
    return {
      schemaVersion: score.schemaVersion,
      applicationId: score.applicationId,
      jobId: score.jobId,
      candidateId: score.candidateId,
      candidateCvId: score.candidateCvId,
      resultId: score.resultId,
      status,
      score: ready ? score.score : null,
      scoreMeaning: score.scoreMeaning,
      experimental: true,
      rankingPosition: null,
      automaticallyReject: false,
      hiringDecision: null,
      attributionStatus: 'UNAVAILABLE',
      ...freshness,
      ...(status === 'UNAVAILABLE' && AI2_UNAVAILABLE_REASONS.includes(reason ?? '')
        ? { reason }
        : {}),
      ...(ready
        ? {
            modelVersion: score.modelVersion,
            jobSnapshotSha256: score.jobSnapshotSha256,
            candidateSnapshotSha256: score.candidateSnapshotSha256,
            referenceDate: score.referenceDate,
            ...(score.inputContract === 'M1_REQUIREMENT_OBSERVATIONS_V1'
              ? {
                  inputContract: score.inputContract,
                  planSchemaVersion: score.planSchemaVersion,
                  planContentSha256: score.planContentSha256,
                }
              : {}),
          }
        : {}),
    };
  }

  async getCompanyApplicationHrReview(user: AuthUser, id: string): Promise<MatchHrReview | null> {
    const application = await this.findCompanyApplication(user, id);
    const review = await this.internalClient.getLatestApplicationHrReview(application.id);
    if (!review) return null;
    if (
      review.applicationId !== application.id ||
      review.jobId !== application.jobId ||
      review.candidateId !== application.candidateId ||
      review.candidateCvId !== application.candidateCvId ||
      review.schemaVersion !== 'hr-review-v1' ||
      review.candidateSupportVerified !== false ||
      review.automaticallyReject !== false ||
      review.overallFitScore !== null ||
      review.hiringDecision !== null ||
      review.rankingPosition !== null
    ) {
      throw new ServiceUnavailableException(
        'HR review identity does not match the submitted application',
      );
    }
    return { ...review, baselineDiagnostics: null };
  }

  async summarizeCompanyApplicationEvidence(
    user: AuthUser,
    id: string,
    options?: { locale?: 'vi' | 'en' | 'ja'; forceRefresh?: boolean },
  ) {
    const application = await this.findCompanyApplication(user, id);
    const review = await this.getCompanyApplicationHrReview(user, id);
    if (!review || !Array.isArray(review.requirements) || review.requirements.length === 0) {
      throw new BadRequestException({
        code: ERROR_CODES.COMMON.VALIDATION_FAILED,
        message: 'AI1 matching evidence is not ready for summarization',
      });
    }

    const locale = options?.locale ?? 'vi';
    const forceRefresh = options?.forceRefresh === true;

    if (!forceRefresh) {
      const stored = this.readStoredEvidenceSummary(
        application.aiSummarySnapshot,
        review.resultId,
        locale,
      );
      if (stored) {
        return { ...stored, cached: true };
      }
    }

    return this.generateAndPersistEvidenceSummary(application, review, locale, forceRefresh);
  }

  async precomputeEvidenceSummary(applicationId: string): Promise<void> {
    try {
      const application = await this.applicationRepo.findOne({ where: { id: applicationId } });
      if (!application || !this.activeStatuses.includes(application.status)) {
        return;
      }
      const review = await this.internalClient.getLatestApplicationHrReview(application.id);
      if (!review || !Array.isArray(review.requirements) || review.requirements.length === 0) {
        return;
      }
      if (this.readStoredEvidenceSummary(application.aiSummarySnapshot, review.resultId, 'vi')) {
        return;
      }
      await this.generateAndPersistEvidenceSummary(application, review, 'vi', false);
    } catch (error) {
      this.logger.warn(
        `Background AI evidence summary skipped applicationId=${applicationId}: ${(error as Error).message}`,
      );
    }
  }

  private readStoredEvidenceSummary(
    snapshot: object | null | undefined,
    resultId: string,
    locale: 'vi' | 'en' | 'ja',
  ): Record<string, unknown> | null {
    if (!snapshot || typeof snapshot !== 'object') return null;
    const record = snapshot as Record<string, unknown>;
    if (record.resultId === resultId && record.locales && typeof record.locales === 'object') {
      const entry = (record.locales as Record<string, unknown>)[locale];
      if (
        entry &&
        typeof entry === 'object' &&
        (entry as Record<string, unknown>).schemaVersion === 'hr-evidence-summary-v1' &&
        typeof (entry as Record<string, unknown>).summary === 'string'
      ) {
        return entry as Record<string, unknown>;
      }
      return null;
    }
    if (
      record.schemaVersion === 'hr-evidence-summary-v1' &&
      record.resultId === resultId &&
      record.locale === locale &&
      typeof record.summary === 'string'
    ) {
      return record;
    }
    return null;
  }

  private async generateAndPersistEvidenceSummary(
    application: Application,
    review: MatchHrReview,
    locale: 'vi' | 'en' | 'ja',
    forceRefresh: boolean,
  ) {
    const requirements = review.requirements.slice(0, 40).map((req) => ({
      requirementId: req.requirementId,
      text: req.text,
      retrievalStatus: req.retrievalStatus ?? 'NO_EVIDENCE',
      evidence: (req.evidence ?? [])
        .filter((hit) => !(hit.reasonCodes ?? []).includes('LEXICAL_ABSENT_PENALTY'))
        .slice(0, 3)
        .map((hit) => ({
          evidenceId: hit.evidenceId,
          source: hit.source,
          text: hit.text,
          score: hit.similarityScore ?? null,
          reasonCodes: hit.reasonCodes ?? [],
        })),
    }));

    const summary = await this.internalClient.summarizeApplicationEvidence(
      {
        applicationId: application.id,
        candidateId: application.candidateId,
        candidateCvId: application.candidateCvId,
        resultId: review.resultId,
        jobTitle: application.jobTitle || 'Open Position',
        candidateName: application.candidateFullName || undefined,
        locale,
        requirements,
      },
      forceRefresh,
    );

    try {
      const existing = application.aiSummarySnapshot as Record<string, unknown> | null;
      const existingLocales =
        existing &&
        existing.resultId === review.resultId &&
        existing.locales &&
        typeof existing.locales === 'object'
          ? { ...(existing.locales as Record<string, unknown>) }
          : {};
      existingLocales[locale] = summary;
      const nextSnapshot = {
        resultId: review.resultId,
        locales: existingLocales,
      };
      await this.applicationRepo.update(
        { id: application.id },
        { aiSummarySnapshot: nextSnapshot as never },
      );
      application.aiSummarySnapshot = nextSnapshot;
    } catch (error) {
      this.logger.warn(
        `Failed to persist ai_summary_snapshot applicationId=${application.id}: ${(error as Error).message}`,
      );
    }

    return summary;
  }

  async handleCvParsedForMatching(payload: {
    candidateCvId: string;
    documentId?: string;
    normalizedPayload: ParsedResume;
  }): Promise<void> {
    const applications = await this.applicationRepo.find({
      where: {
        candidateCvId: payload.candidateCvId,
        ...(payload.documentId ? { cvDocumentId: payload.documentId } : {}),
        status: In(this.activeStatuses),
        autoMatchRequested: true,
      },
      order: { submittedAt: 'ASC' },
    });

    for (const application of applications) {
      if (application.cvParseStatus !== 'PARSED') {
        application.cvParseStatus = 'PARSED';
        await this.applicationRepo.save(application);
      }
      await this.createMatchRequestForApplication(
        application,
        application.candidateUserId,
        payload.normalizedPayload,
        'AUTO_APPLICATION',
      );
    }
  }

  async handleCvParseFailedForMatching(payload: {
    candidateCvId: string;
    documentId?: string;
    errorMessage?: string;
  }): Promise<void> {
    const applications = await this.applicationRepo.find({
      where: {
        candidateCvId: payload.candidateCvId,
        ...(payload.documentId ? { cvDocumentId: payload.documentId } : {}),
        status: In(this.activeStatuses),
        cvParseStatus: 'PARSING',
        autoMatchRequested: true,
      },
      order: { submittedAt: 'ASC' },
    });

    for (const application of applications) {
      application.cvParseStatus = 'FAILED';
      await this.applicationRepo.save(application);
      this.logger.warn(
        `Application matching CV parse failed applicationId=${application.id} candidateCvId=${application.candidateCvId}: ${payload.errorMessage ?? 'unknown error'}`,
      );
    }
  }

  async getRecruiterStats(
    user: AuthUser,
    query: RecruiterApplicationStatsQueryDto,
  ): Promise<RecruiterApplicationStatsDto> {
    this.assertRecruiter(user);
    const { from, to } = this.resolveStatsWindow(query);

    const statusRows = await this.applicationRepo
      .createQueryBuilder('application')
      .select('application.status', 'status')
      .addSelect('COUNT(application.id)', 'count')
      .where('application.companyId = :companyId', { companyId: user.companyId })
      .andWhere('application.submittedAt >= :from', { from })
      .andWhere('application.submittedAt <= :to', { to })
      .groupBy('application.status')
      .getRawMany<{ status: ApplicationStage; count: string }>();

    const byStatus = this.emptyApplicationStatusCounts();
    for (const row of statusRows) {
      byStatus[row.status] = Number(row.count);
    }

    const dayRows = await this.applicationRepo
      .createQueryBuilder('application')
      .select(`TO_CHAR(DATE("application"."submitted_at"), 'YYYY-MM-DD')`, 'date')
      .addSelect('application.status', 'status')
      .addSelect('COUNT(application.id)', 'count')
      .where('application.companyId = :companyId', { companyId: user.companyId })
      .andWhere('application.submittedAt >= :from', { from })
      .andWhere('application.submittedAt <= :to', { to })
      .groupBy('date')
      .addGroupBy('application.status')
      .orderBy('date', 'ASC')
      .getRawMany<{ date: string; status: ApplicationStage; count: string }>();

    const byDay = this.buildDailyStats(from, to, dayRows);
    const total = Object.values(byStatus).reduce((sum, value) => sum + value, 0);
    const responded = byStatus.OFFERED + byStatus.REJECTED;
    return {
      total,
      byStatus,
      byDay,
      responseRate: total > 0 ? Math.round((responded / total) * 100) : 0,
    };
  }

  async updateCompanyStage(
    user: AuthUser,
    id: string,
    dto: UpdateApplicationStageDto,
  ): Promise<ApplicationResponseDto> {
    const application = await this.findCompanyApplication(user, id);
    if (![ApplicationStage.OFFERED, ApplicationStage.REJECTED].includes(dto.status)) {
      throw new BadRequestException({
        code: ERROR_CODES.APPLICATION.INVALID_STAGE_TRANSITION,
        message: 'Recruiters can only mark applications as offered or rejected',
      });
    }
    if (application.status !== ApplicationStage.SUBMITTED) {
      throw new ConflictException({
        code: ERROR_CODES.APPLICATION.DECISION_ALREADY_COMPLETED,
        message: 'Application has already been processed.',
      });
    }

    const previousStatus = application.status;
    application.status = dto.status;
    application.statusNote = dto.note?.trim() || null;
    const decidedAt = new Date();
    application.decidedAt = decidedAt;
    const saved = await this.applicationRepo.manager.transaction(async (manager) => {
      const saved = await manager.save(application);
      await this.publishStageChanged(saved, previousStatus, manager);
      await this.recordProgressEventOnce(
        saved,
        ApplicationProgressStep.RESPONDED,
        ApplicationProgressActorType.RECRUITER,
        user.id,
        decidedAt,
        saved.statusNote,
        { status: saved.status },
        manager,
      );
      return saved;
    });
    this.logger.log(
      `Application stage changed applicationId=${saved.id} ${previousStatus}->${saved.status} recruiterUserId=${user.id}`,
    );
    return this.mapApplication(saved);
  }

  async getMineCvDownload(user: AuthUser, id: string): Promise<ApplicationCvDownloadDto> {
    this.assertCandidate(user);
    return this.getCvDownload(await this.findMine(user, id));
  }

  async getCompanyCvDownload(user: AuthUser, id: string): Promise<ApplicationCvDownloadDto> {
    const application = await this.findCompanyApplication(user, id);
    const download = await this.getCvDownload(application);
    const now = new Date();
    await this.applicationRepo.manager.transaction(async (manager) => {
      await this.recordProgressEventOnce(
        application,
        ApplicationProgressStep.CV_RECEIVED,
        ApplicationProgressActorType.SYSTEM,
        null,
        now,
        null,
        null,
        manager,
      );
      const cvViewedCreated = await this.recordProgressEventOnce(
        application,
        ApplicationProgressStep.CV_VIEWED,
        ApplicationProgressActorType.RECRUITER,
        user.id,
        now,
        null,
        null,
        manager,
      );
      if (cvViewedCreated) {
        await this.applicationEventPublisher.publishApplicationCvViewed(
          {
            applicationId: application.id,
            jobId: application.jobId,
            jobTitle: application.jobTitle,
            companyId: application.companyId,
            companyName: application.companyName,
            companyLogoUrl: application.companyLogoUrl,
            companyLogoDocumentId: application.companyLogoDocumentId,
            candidateId: application.candidateId,
            candidateUserId: application.candidateUserId,
            candidateFullName: application.candidateFullName,
            candidateAvatarDocumentId: application.candidateAvatarDocumentId,
            viewedByUserId: user.id,
            viewedAt: now.toISOString(),
          },
          manager,
        );
      }
    });
    return download;
  }

  async handleJobUnpublished(payload: JobLifecyclePayload): Promise<void> {
    // Existing applications remain actionable for recruiters.
    this.logger.log(
      `Job unpublished event received jobId=${payload.jobId}; applications unchanged`,
    );
  }

  async handleJobClosed(payload: JobLifecyclePayload): Promise<void> {
    const applications = await this.applicationRepo.find({
      where: { jobId: payload.jobId, status: In(this.activeStatuses) },
    });
    for (const application of applications) {
      const previousStatus = application.status;
      application.status = ApplicationStage.CANCELLED;
      application.statusNote = payload.reason?.trim() || 'Job was closed';
      const cancelledAt = new Date();
      application.cancelledAt = cancelledAt;
      await this.applicationRepo.manager.transaction(async (manager) => {
        const saved = await manager.save(application);
        await this.publishStageChanged(saved, previousStatus, manager);
        await this.recordProgressEventOnce(
          saved,
          ApplicationProgressStep.CANCELLED,
          ApplicationProgressActorType.SYSTEM,
          null,
          cancelledAt,
          saved.statusNote,
          { jobId: payload.jobId },
          manager,
        );
      });
    }
    this.logger.log(
      `Job closed event processed jobId=${payload.jobId} cancelledApplications=${applications.length}`,
    );
  }

  async syncCandidateProfileSnapshot(
    payload: CandidateProfileSnapshotChangedPayload,
  ): Promise<void> {
    const update = (repo: Repository<Application>) =>
      repo.update(
        { candidateUserId: payload.candidateUserId },
        {
          candidateFullName: payload.fullName ?? null,
          candidateEmail: payload.email ?? null,
          candidatePhone: payload.phone ?? null,
          candidateAvatarDocumentId: payload.avatarDocumentId ?? null,
        },
      );
    const changedAt = payload.changedAt;
    const result = changedAt
      ? await this.applicationRepo.manager.transaction(async (manager) => {
          if (
            await acceptSnapshot(
              manager,
              'candidate.profile-snapshot-changed',
              payload.candidateUserId,
              changedAt,
            )
          ) {
            return update(manager.getRepository(Application));
          }
        })
      : await update(this.applicationRepo);
    this.logger.log(
      `Candidate application snapshot synced candidateUserId=${payload.candidateUserId} affected=${result?.affected ?? 0}`,
    );
  }

  async getCvDocumentRetention(
    documentId: string,
    terminalBefore?: string,
  ): Promise<CvDocumentRetentionResponseDto> {
    const terminalCutoff = terminalBefore ? new Date(terminalBefore) : new Date();
    const terminalStatuses = [ApplicationStage.REJECTED, ApplicationStage.CANCELLED];

    const [activeApplicationCount, recentTerminalApplicationCount, blockingApplication] =
      await Promise.all([
        this.applicationRepo.count({
          where: {
            cvDocumentId: documentId,
            status: In(this.activeStatuses),
          },
        }),
        this.applicationRepo
          .createQueryBuilder('application')
          .where('application.cvDocumentId = :documentId', { documentId })
          .andWhere('application.status IN (:...terminalStatuses)', { terminalStatuses })
          .andWhere(
            'COALESCE(application.decidedAt, application.withdrawnAt, application.cancelledAt, application.updatedAt) >= :terminalCutoff',
            { terminalCutoff },
          )
          .getCount(),
        this.applicationRepo.findOne({
          where: [
            { cvDocumentId: documentId, status: In(this.activeStatuses) },
            { cvDocumentId: documentId, status: In(terminalStatuses) },
          ],
          order: { updatedAt: 'DESC' },
        }),
      ]);

    return {
      documentId,
      canDelete: activeApplicationCount === 0 && recentTerminalApplicationCount === 0,
      activeApplicationCount,
      recentTerminalApplicationCount,
      blockingStatus:
        activeApplicationCount > 0 || recentTerminalApplicationCount > 0
          ? (blockingApplication?.status ?? null)
          : null,
    };
  }

  async updateMatchSnapshot(
    id: string,
    dto: UpdateApplicationMatchSnapshotDto,
  ): Promise<ApplicationResponseDto> {
    const application = await this.applicationRepo.findOne({ where: { id } });
    if (!application) {
      throw this.notFound();
    }
    if (!isUnavailableMatchScore({ ...dto, totalScore: dto.matchScore })) {
      throw new BadRequestException('Aggregate scoring is unavailable until AI2');
    }
    // Completion is read from latest-result. Preserve stored history; replay is a no-op.
    return this.mapApplication(application);
  }

  private async queueMatchingWhenCvReady(
    application: Application,
    applyParsedCvToProfile = false,
  ): Promise<void> {
    try {
      await this.requestMatchWhenCvReady(
        application,
        application.candidateUserId,
        'AUTO_APPLICATION',
        applyParsedCvToProfile,
      );
    } catch (error) {
      this.logger.warn(
        `Failed to queue matching prerequisite applicationId=${application.id}: ${(error as Error).message}`,
      );
    }
  }

  private async requestMatchWhenCvReady(
    application: Application,
    requestedByUserId: string,
    requestType: 'AUTO_APPLICATION' | 'RECRUITER_MANUAL',
    applyParsedCvToProfile = false,
  ): Promise<MatchRequestSnapshot> {
    if (application.cvParseStatus === 'PARSED') {
      try {
        const parsedResult = await this.internalClient.getLatestCvParseResult(
          application.candidateCvId,
        );
        if (
          parsedResult.candidateId !== application.candidateId ||
          parsedResult.candidateCvId !== application.candidateCvId ||
          parsedResult.documentId !== application.cvDocumentId
        ) {
          throw new ConflictException(
            'Parsed CV result does not match the document on the application',
          );
        }
        return this.createMatchRequestForApplication(
          application,
          requestedByUserId,
          parsedResult.normalizedPayload,
          requestType,
        );
      } catch (error) {
        if (!this.isMissingCvParseResult(error)) {
          throw error;
        }
        this.logger.warn(
          `Application matching could not find parsed CV result, requesting reparse applicationId=${application.id} candidateCvId=${application.candidateCvId}`,
        );
      }
    }

    if (application.cvParseStatus === 'PARSING') {
      this.logger.log(
        `Application matching waits for CV parsing applicationId=${application.id} candidateCvId=${application.candidateCvId}`,
      );
      return this.waitingForCvParseSnapshot(application, requestType);
    }

    const cv = await this.internalClient.requestCandidateCvParse({
      candidateId: application.candidateId,
      candidateCvId: application.candidateCvId,
      requestedByUserId,
      applyToProfile: applyParsedCvToProfile,
      ...(application.cvParseStatus === 'PARSED' ? { force: true } : {}),
    });
    if (application.cvParseStatus !== cv.parseStatus) {
      application.cvParseStatus = cv.parseStatus;
      await this.applicationRepo.save(application);
    }
    this.logger.log(
      `Requested CV parsing before matching applicationId=${application.id} candidateCvId=${application.candidateCvId}`,
    );
    return this.waitingForCvParseSnapshot(application, requestType);
  }

  private waitingForCvParseSnapshot(
    application: Application,
    requestType: 'AUTO_APPLICATION' | 'RECRUITER_MANUAL',
  ): MatchRequestSnapshot {
    return {
      id: null,
      applicationId: application.id,
      status: 'WAITING_FOR_CV_PARSE',
      requestType,
    };
  }

  private async createMatchRequestForApplication(
    application: Application,
    requestedByUserId: string,
    parsedResume: ParsedResume,
    requestType: 'AUTO_APPLICATION' | 'RECRUITER_MANUAL',
  ): Promise<MatchRequestSnapshot> {
    return this.internalClient.createApplicationMatchRequest({
      id: application.id,
      jobId: application.jobId,
      candidateId: application.candidateId,
      candidateUserId: application.candidateUserId,
      candidateCvId: application.candidateCvId,
      cvDocumentId: application.cvDocumentId,
      requestedByUserId,
      requestType,
      parsedResume,
    });
  }

  private isMissingCvParseResult(error: unknown): boolean {
    if (!(error instanceof HttpException)) {
      return false;
    }
    const response = error.getResponse();
    if (typeof response === 'string') {
      return false;
    }
    const body = this.unwrapErrorBody(response as Record<string, unknown>);
    return (
      body.code === ERROR_CODES.COMMON.NOT_FOUND &&
      body.message?.toLowerCase().includes('parsed cv result') === true
    );
  }

  private unwrapErrorBody(response: Record<string, unknown>): { code?: string; message?: string } {
    const nestedError = response.error;
    if (nestedError && typeof nestedError === 'object') {
      return nestedError as { code?: string; message?: string };
    }
    return response as { code?: string; message?: string };
  }

  private async getCvDownload(application: Application): Promise<ApplicationCvDownloadDto> {
    const document = await this.internalClient.getDocumentDownload(application.cvDocumentId);
    return {
      documentId: document.id,
      fileName: document.fileName,
      mimeType: document.mimeType,
      size: document.size,
      url: document.url,
      expiresInSeconds: document.expiresInSeconds,
    };
  }

  private async findMine(user: AuthUser, id: string): Promise<Application> {
    const application = await this.applicationRepo.findOne({
      where: { id, candidateUserId: user.id },
    });
    if (!application) {
      throw this.notFound();
    }
    return application;
  }

  private async findCompanyApplication(user: AuthUser, id: string): Promise<Application> {
    this.assertRecruiter(user);
    const application = await this.applicationRepo.findOne({
      where: { id, companyId: user.companyId },
    });
    if (!application) {
      throw this.notFound();
    }
    return application;
  }

  private async publishStageChanged(
    application: Application,
    previousStatus: ApplicationStage,
    manager: EntityManager,
  ): Promise<void> {
    await this.applicationEventPublisher.publishApplicationStageChanged(
      {
        applicationId: application.id,
        jobId: application.jobId,
        jobTitle: application.jobTitle,
        companyId: application.companyId,
        companyName: application.companyName,
        companyLogoUrl: application.companyLogoUrl,
        companyLogoDocumentId: application.companyLogoDocumentId,
        candidateId: application.candidateId,
        candidateUserId: application.candidateUserId,
        candidateFullName: application.candidateFullName,
        candidateAvatarDocumentId: application.candidateAvatarDocumentId,
        previousStatus,
        status: application.status,
        note: application.statusNote,
        changedAt: new Date().toISOString(),
      },
      manager,
    );
  }

  private assertCandidate(user: AuthUser): void {
    if (user.role !== UserRole.CANDIDATE) {
      throw new ForbiddenException({
        code: ERROR_CODES.COMMON.FORBIDDEN,
        message: 'Only candidates can manage their applications',
      });
    }
  }

  private assertRecruiter(user: AuthUser): void {
    if (user.role !== UserRole.RECRUITER || !user.companyId) {
      throw new ForbiddenException({
        code: ERROR_CODES.COMMON.FORBIDDEN,
        message: 'Only recruiters with a company can manage applications',
      });
    }
  }

  private notFound(): NotFoundException {
    return new NotFoundException({
      code: ERROR_CODES.APPLICATION.APPLICATION_NOT_FOUND,
      message: 'Application not found',
    });
  }

  private invalidTransition(): ConflictException {
    return new ConflictException({
      code: ERROR_CODES.APPLICATION.INVALID_STAGE_TRANSITION,
      message: 'Application status transition is not allowed',
    });
  }

  private paginate<T>(data: T[], page: number, limit: number, total: number) {
    return {
      data,
      meta: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  private async recordProgressEventOnce(
    application: Application,
    step: ApplicationProgressStep,
    actorType: ApplicationProgressActorType,
    actorUserId: string | null,
    occurredAt: Date,
    note: string | null = null,
    metadata: Record<string, unknown> | null = null,
    manager?: EntityManager,
  ): Promise<boolean> {
    const progressRepo = manager?.getRepository(ApplicationProgressEvent) ?? this.progressEventRepo;
    const appRepo = manager?.getRepository(Application) ?? this.applicationRepo;
    const existing = await progressRepo.findOne({
      where: { applicationId: application.id, step },
    });
    let created = false;
    if (!existing) {
      await progressRepo.save(
        progressRepo.create({
          applicationId: application.id,
          step,
          title: this.progressTitle(step),
          description: null,
          actorType,
          actorUserId,
          note,
          metadata,
          occurredAt,
        }),
      );
      created = true;
    }

    let changed = false;
    if (
      !application.currentProgressStep ||
      this.progressRank(step) > this.progressRank(application.currentProgressStep)
    ) {
      application.currentProgressStep = step;
      changed = true;
    }
    if (step === ApplicationProgressStep.CV_RECEIVED && !application.firstCvReceivedAt) {
      application.firstCvReceivedAt = occurredAt;
      changed = true;
    }
    if (step === ApplicationProgressStep.CV_VIEWED && !application.firstCvViewedAt) {
      application.firstCvViewedAt = occurredAt;
      changed = true;
    }
    if (changed) {
      await appRepo.save(application);
    }
    return created;
  }

  private progressTitle(step: ApplicationProgressStep): string {
    switch (step) {
      case ApplicationProgressStep.CV_SUBMITTED:
        return 'Ứng viên gửi hồ sơ thành công';
      case ApplicationProgressStep.CV_RECEIVED:
        return 'NTD đã tiếp nhận hồ sơ';
      case ApplicationProgressStep.CV_VIEWED:
        return 'NTD đã xem CV';
      case ApplicationProgressStep.RESPONDED:
        return 'NTD đã phản hồi hồ sơ';
      case ApplicationProgressStep.CANCELLED:
        return 'Hồ sơ ứng tuyển đã bị hủy';
    }
  }

  private progressRank(step: ApplicationProgressStep): number {
    switch (step) {
      case ApplicationProgressStep.CV_SUBMITTED:
        return 1;
      case ApplicationProgressStep.CV_RECEIVED:
        return 2;
      case ApplicationProgressStep.CV_VIEWED:
        return 3;
      case ApplicationProgressStep.RESPONDED:
        return 4;
      case ApplicationProgressStep.CANCELLED:
        return 5;
    }
  }

  private async listProgressEvents(applicationId: string): Promise<ApplicationProgressEvent[]> {
    return this.progressEventRepo.find({
      where: { applicationId },
      order: { occurredAt: 'DESC', createdAt: 'DESC' },
    });
  }

  private async getProgressEventsByApplicationId(
    applicationIds: string[],
  ): Promise<Map<string, ApplicationProgressEvent[]>> {
    if (applicationIds.length === 0) {
      return new Map();
    }
    const events = await this.progressEventRepo.find({
      where: { applicationId: In(applicationIds) },
      order: { occurredAt: 'DESC', createdAt: 'DESC' },
    });
    const byApplicationId = new Map<string, ApplicationProgressEvent[]>();
    for (const event of events) {
      const bucket = byApplicationId.get(event.applicationId) ?? [];
      bucket.push(event);
      byApplicationId.set(event.applicationId, bucket);
    }
    return byApplicationId;
  }

  private buildCompanyCandidateWhere(
    companyId: string,
    query: RecruiterCandidateQueryDto,
  ): { whereSql: string; params: unknown[] } {
    const clauses = ['"company_id" = $1', '"deleted_at" IS NULL'];
    const params: unknown[] = [companyId];
    const addParam = (value: unknown): string => {
      params.push(value);
      return `$${params.length}`;
    };

    if (query.jobId) {
      clauses.push(`"job_id" = ${addParam(query.jobId)}`);
    }
    if (query.status) {
      clauses.push(`"status" = ${addParam(query.status)}`);
    }
    if (query.search?.trim()) {
      const searchParam = addParam(`%${query.search.trim()}%`);
      clauses.push(
        `("candidate_full_name" ILIKE ${searchParam} OR "candidate_email" ILIKE ${searchParam} OR "job_title" ILIKE ${searchParam})`,
      );
    }

    return { whereSql: clauses.join(' AND '), params };
  }

  private companyCandidateSortSql(sortBy: RecruiterCandidateSortBy, sortOrder: SortOrder): string {
    const direction = sortOrder === SortOrder.ASC ? 'ASC' : 'DESC';
    switch (sortBy) {
      case RecruiterCandidateSortBy.APPLICATION_COUNT:
        return `"applicationCount" ${direction}, "lastAppliedAt" DESC`;
      case RecruiterCandidateSortBy.CANDIDATE_NAME:
        return `"fullName" ${direction} NULLS LAST, "lastAppliedAt" DESC`;
      case RecruiterCandidateSortBy.LAST_APPLIED_AT:
      default:
        return `"lastAppliedAt" ${direction}`;
    }
  }

  private async mapRecruiterCandidateRow(
    row: RecruiterCandidateRawRow,
  ): Promise<RecruiterCandidateListItemDto> {
    const snapshot = await this.getCandidateSnapshotBestEffort(row.candidateId);
    return {
      candidateId: row.candidateId,
      candidateUserId: row.candidateUserId,
      fullName: row.fullName,
      email: row.email,
      phone: row.phone,
      avatarDocumentId: row.avatarDocumentId,
      avatarUrl: await this.resolveAvatarUrl(row.avatarDocumentId),
      headline: snapshot?.headline ?? null,
      location: snapshot?.location ?? null,
      skills: this.mapCandidateSkills(snapshot),
      latestApplicationId: row.latestApplicationId,
      latestJobId: row.latestJobId,
      latestJobTitle: row.latestJobTitle,
      latestStatus: row.latestStatus,
      applicationCount: Number(row.applicationCount),
      lastAppliedAt: new Date(row.lastAppliedAt),
      bestMatchScore: null,
      bestMatchLevel: null,
      bestMatchedApplicationId: null,
      bestMatchedJobId: null,
      bestMatchedJobTitle: null,
    };
  }

  private async getCandidateSnapshotBestEffort(
    candidateId: string,
  ): Promise<CandidateMatchingSnapshot | null> {
    try {
      return await this.internalClient.getCandidateMatchingSnapshot(candidateId);
    } catch (error) {
      this.logger.warn(
        `Failed to load candidate matching snapshot candidateId=${candidateId}: ${(error as Error).message}`,
      );
      return null;
    }
  }

  private mapCandidateSkills(
    snapshot: CandidateMatchingSnapshot | null,
  ): RecruiterCandidateSkillDto[] {
    return (
      snapshot?.skills.map((skill) => ({
        name: skill.name,
        level: skill.level,
        yearsOfExperience: skill.yearsOfExperience,
      })) ?? []
    );
  }

  private mapProgress(
    application: Application,
    events: ApplicationProgressEvent[],
  ): ApplicationProgressDto {
    const latestEventId = events[0]?.id ?? null;
    return {
      currentProgressStep: application.currentProgressStep,
      events: events.map(
        (event): ApplicationProgressEventDto => ({
          id: event.id,
          step: event.step,
          title: event.title,
          description: event.description,
          actorType: event.actorType,
          actorUserId: event.actorUserId,
          note: event.note,
          metadata: event.metadata,
          occurredAt: event.occurredAt,
          isLatest: event.id === latestEventId,
        }),
      ),
    };
  }

  private async mapApplication(
    application: Application,
    options: {
      includeProgress?: boolean;
      progressEvents?: ApplicationProgressEvent[];
    } = {},
  ): Promise<ApplicationResponseDto> {
    const progressEvents =
      options.progressEvents ??
      (options.includeProgress ? await this.listProgressEvents(application.id) : []);
    return {
      id: application.id,
      jobId: application.jobId,
      jobTitle: application.jobTitle,
      companyId: application.companyId,
      companyName: application.companyName,
      companyLogoUrl: application.companyLogoUrl,
      companyLogoDocumentId: application.companyLogoDocumentId,
      candidateId: application.candidateId,
      candidateUserId: application.candidateUserId,
      candidateFullName: application.candidateFullName,
      candidateEmail: application.candidateEmail,
      candidatePhone: application.candidatePhone,
      candidateAvatarDocumentId: application.candidateAvatarDocumentId,
      candidateAvatarUrl: await this.resolveAvatarUrl(application.candidateAvatarDocumentId),
      candidateCvId: application.candidateCvId,
      cvDocumentId: application.cvDocumentId,
      cvTitle: application.cvTitle,
      cvFileName: application.cvFileName,
      cvMimeType: application.cvMimeType,
      cvSize: application.cvSize,
      cvParseStatus: application.cvParseStatus,
      coverLetter: application.coverLetter,
      status: application.status,
      statusNote: application.statusNote,
      currentProgressStep: application.currentProgressStep,
      progress: options.includeProgress ? this.mapProgress(application, progressEvents) : null,
      matchScore: null,
      matchLevel: null,
      matchRecommendation: null,
      matchDecision: null,
      matchPriority: null,
      matchSummary: null,
      matchMatchedSkills: null,
      matchMissingSkills: null,
      matchNextActions: null,
      matchRiskFlags: null,
      matchRequirementMatches: null,
      matchRankingFeatures: null,
      matchModelMetadata: null,
      scoringStatus: 'NOT_AVAILABLE',
      submittedAt: application.submittedAt,
      decidedAt: application.decidedAt,
      cancelledAt: application.cancelledAt,
      firstCvReceivedAt: application.firstCvReceivedAt,
      firstCvViewedAt: application.firstCvViewedAt,
      createdAt: application.createdAt,
      updatedAt: application.updatedAt,
    };
  }

  private async resolveAvatarUrl(documentId: string | null): Promise<string | null> {
    if (!documentId) {
      return null;
    }
    try {
      const document = await this.internalClient.getDocumentDownload(documentId);
      return document.url;
    } catch (error) {
      this.logger.warn(
        `Failed to resolve candidate avatar URL documentId=${documentId}: ${(error as Error).message}`,
      );
      return null;
    }
  }

  private resolveStatsWindow(query: RecruiterApplicationStatsQueryDto): {
    from: Date;
    to: Date;
  } {
    const now = new Date();
    const to = query.to ? this.parseDateQuery(query.to) : now;
    to.setHours(23, 59, 59, 999);
    const from = query.from
      ? this.parseDateQuery(query.from)
      : new Date(to.getTime() - 5 * 24 * 60 * 60 * 1000);
    from.setHours(0, 0, 0, 0);
    if (from.getTime() > to.getTime()) {
      throw new BadRequestException({
        code: ERROR_CODES.COMMON.VALIDATION_FAILED,
        message: 'from must be before or equal to to',
      });
    }
    return { from, to };
  }

  private parseDateQuery(value: string): Date {
    const [year, month, day] = value.split('T')[0].split('-').map(Number);
    return new Date(year, month - 1, day);
  }

  private emptyApplicationStatusCounts(): RecruiterApplicationStatusCountsDto {
    return {
      [ApplicationStage.SUBMITTED]: 0,
      [ApplicationStage.OFFERED]: 0,
      [ApplicationStage.REJECTED]: 0,
      [ApplicationStage.CANCELLED]: 0,
    };
  }

  private buildDailyStats(
    from: Date,
    to: Date,
    rows: Array<{ date: string; status: ApplicationStage; count: string }>,
  ): RecruiterApplicationDailyStatsDto[] {
    const byDate = new Map<string, RecruiterApplicationDailyStatsDto>();
    for (const date of this.dateRange(from, to)) {
      byDate.set(date, {
        date,
        submitted: 0,
        offered: 0,
        rejected: 0,
        cancelled: 0,
      });
    }
    for (const row of rows) {
      const bucket = byDate.get(row.date);
      if (!bucket) {
        continue;
      }
      bucket[this.dailyStatusKey(row.status)] = Number(row.count);
    }
    return [...byDate.values()];
  }

  private dateRange(from: Date, to: Date): string[] {
    const dates: string[] = [];
    const cursor = new Date(from);
    while (cursor.getTime() <= to.getTime()) {
      dates.push(this.formatDateKey(cursor));
      cursor.setDate(cursor.getDate() + 1);
    }
    return dates;
  }

  private formatDateKey(date: Date): string {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  private dailyStatusKey(
    status: ApplicationStage,
  ): keyof Omit<RecruiterApplicationDailyStatsDto, 'date'> {
    switch (status) {
      case ApplicationStage.OFFERED:
        return 'offered';
      case ApplicationStage.REJECTED:
        return 'rejected';
      case ApplicationStage.CANCELLED:
        return 'cancelled';
      case ApplicationStage.SUBMITTED:
      default:
        return 'submitted';
    }
  }

  private assertScoreQueryUnavailable(query: {
    matchLevel?: unknown;
    minMatchScore?: unknown;
    sortBy?: string;
  }): void {
    if (
      query.matchLevel !== undefined ||
      query.minMatchScore !== undefined ||
      query.sortBy === RecruiterApplicationSortBy.MATCH_SCORE ||
      query.sortBy === RecruiterCandidateSortBy.BEST_MATCH_SCORE
    ) {
      throw new BadRequestException('Score filters and sorting are unavailable until AI2');
    }
  }
}

export interface JobLifecyclePayload {
  jobId: string;
  companyId?: string;
  reason?: string | null;
  closedAt?: string;
  unpublishedAt?: string;
}

export interface CandidateProfileSnapshotChangedPayload {
  candidateId: string;
  candidateUserId: string;
  fullName?: string | null;
  email?: string | null;
  phone?: string | null;
  avatarDocumentId?: string | null;
  changedAt?: string;
}
