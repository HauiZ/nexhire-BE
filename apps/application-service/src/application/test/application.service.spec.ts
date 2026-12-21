import { HttpException } from '@nestjs/common';
import { ApplicationProgressStep, ApplicationStage, ERROR_CODES, UserRole } from '@nexhire/shared';
import { EntityManager, Repository } from 'typeorm';
import { ApplicationInternalClientService } from '../application-internal-client.service';
import { ApplicationService } from '../application.service';
import { Application, ApplicationMatchLevel } from '../entities/application.entity';
import {
  ApplicationProgressActorType,
  ApplicationProgressEvent,
} from '../entities/application-progress-event.entity';
import { ApplicationEventPublisher } from '../events/application-event.publisher';

type MockRepo = {
  count: jest.Mock;
  find: jest.Mock;
  findOne: jest.Mock;
  save: jest.Mock;
  create: jest.Mock;
  createQueryBuilder: jest.Mock;
  query: jest.Mock;
  update: jest.Mock;
};

const candidateUser = { id: '11111111-1111-1111-1111-111111111111', role: UserRole.CANDIDATE };
const recruiterUser = {
  id: '22222222-2222-2222-2222-222222222222',
  role: UserRole.RECRUITER,
  companyId: '33333333-3333-3333-3333-333333333333',
};

const application: Application = {
  id: '44444444-4444-4444-4444-444444444444',
  jobId: '55555555-5555-5555-5555-555555555555',
  jobTitle: 'Backend Engineer',
  companyId: recruiterUser.companyId,
  companyName: 'Nexhire',
  companyLogoUrl: null,
  companyLogoDocumentId: null,
  candidateId: '66666666-6666-6666-6666-666666666666',
  candidateUserId: candidateUser.id,
  candidateFullName: 'Candidate One',
  candidateEmail: 'candidate@nexhire.vn',
  candidatePhone: null,
  candidateAvatarDocumentId: null,
  candidateCvId: '77777777-7777-7777-7777-777777777777',
  cvDocumentId: '88888888-8888-8888-8888-888888888888',
  cvTitle: 'CV.pdf',
  cvFileName: 'CV.pdf',
  cvMimeType: 'application/pdf',
  cvSize: 1234,
  cvParseStatus: 'PARSED',
  coverLetter: null,
  status: ApplicationStage.SUBMITTED,
  statusNote: null,
  currentProgressStep: null,
  matchScore: null,
  matchLevel: null,
  autoMatchRequested: false,
  submittedAt: new Date('2026-07-15T00:00:00.000Z'),
  withdrawnAt: null,
  decidedAt: null,
  cancelledAt: null,
  firstCvReceivedAt: null,
  firstCvViewedAt: null,
  createdAt: new Date('2026-07-15T00:00:00.000Z'),
  updatedAt: new Date('2026-07-15T00:00:00.000Z'),
  deletedAt: null,
};

const parsedResume = {
  profile: { fullName: 'Candidate One' },
  skills: [],
  experiences: [],
  educations: [],
  certifications: [],
  projects: [],
};

describe('ApplicationService', () => {
  let service: ApplicationService;
  let manager: EntityManager;
  let repo: MockRepo;
  let progressEventRepo: Pick<MockRepo, 'find' | 'findOne' | 'save' | 'create'>;
  let internalClient: {
    getJobApplicationSnapshot: jest.Mock;
    getCandidateApplicationSnapshot: jest.Mock;
    getDocumentDownload: jest.Mock;
    getLatestCvParseResult: jest.Mock;
    getLatestApplicationMatchResult: jest.Mock;
    getLatestApplicationHrReview: jest.Mock;
    getLatestApplicationAi2Demo: jest.Mock;
    getApplicationAi2Pool: jest.Mock;
    getCurrentAi2JobPlan: jest.Mock;
    getCandidateMatchingSnapshot: jest.Mock;
    createApplicationMatchRequest: jest.Mock;
    requestCandidateCvParse: jest.Mock;
  };
  let applicationEventPublisher: {
    publishApplicationSubmitted: jest.Mock;
    publishApplicationStageChanged: jest.Mock;
    publishApplicationCvViewed: jest.Mock;
  };

  beforeEach(() => {
    repo = {
      count: jest.fn(),
      find: jest.fn(),
      findOne: jest.fn(),
      save: jest.fn((payload: Application) => Promise.resolve({ ...payload, id: application.id })),
      create: jest.fn((payload: Partial<Application>) => payload),
      createQueryBuilder: jest.fn(),
      query: jest.fn(),
      update: jest.fn().mockResolvedValue(undefined),
    };
    progressEventRepo = {
      find: jest.fn().mockResolvedValue([]),
      findOne: jest.fn().mockResolvedValue(null),
      save: jest.fn((payload: ApplicationProgressEvent) => Promise.resolve(payload)),
      create: jest.fn((payload: Partial<ApplicationProgressEvent>) => payload),
    };
    manager = {
      save: repo.save,
      getRepository: jest.fn((entity) => (entity === Application ? repo : progressEventRepo)),
    } as unknown as EntityManager;
    Object.assign(repo, {
      manager: { transaction: jest.fn((run: (tx: EntityManager) => unknown) => run(manager)) },
    });
    internalClient = {
      getJobApplicationSnapshot: jest.fn().mockResolvedValue({
        id: application.jobId,
        companyId: application.companyId,
        companyName: application.companyName,
        companyLogoUrl: application.companyLogoUrl,
        title: application.jobTitle,
        status: 'PUBLISHED',
        deadline: null,
        isApplyable: true,
      }),
      getCandidateApplicationSnapshot: jest.fn().mockResolvedValue({
        candidateId: application.candidateId,
        candidateUserId: application.candidateUserId,
        fullName: application.candidateFullName,
        email: application.candidateEmail,
        phone: application.candidatePhone,
        avatarDocumentId: application.candidateAvatarDocumentId,
        candidateCvId: application.candidateCvId,
        cvDocumentId: application.cvDocumentId,
        cvTitle: application.cvTitle,
        cvParseStatus: application.cvParseStatus,
      }),
      getDocumentDownload: jest.fn().mockResolvedValue({
        id: application.cvDocumentId,
        fileName: 'CV.pdf',
        mimeType: 'application/pdf',
        size: 1234,
        url: 'https://storage.local/cv',
        expiresInSeconds: 3600,
      }),
      getLatestCvParseResult: jest.fn().mockResolvedValue({
        id: 'parse-result-1',
        parseRequestId: 'parse-request-1',
        candidateId: application.candidateId,
        candidateCvId: application.candidateCvId,
        documentId: application.cvDocumentId,
        normalizedPayload: parsedResume,
        createdAt: '2026-07-15T00:00:00.000Z',
      }),
      getLatestApplicationMatchResult: jest.fn().mockResolvedValue(null),
      getLatestApplicationHrReview: jest.fn().mockResolvedValue(null),
      getLatestApplicationAi2Demo: jest.fn().mockResolvedValue(null),
      getApplicationAi2Pool: jest.fn(),
      getCurrentAi2JobPlan: jest.fn().mockResolvedValue({
        status: 'UNPREPARED',
        current_job_snapshot_sha256: 'a'.repeat(64),
        content_sha256: null,
        plan: null,
      }),
      getCandidateMatchingSnapshot: jest.fn().mockResolvedValue({
        candidateId: application.candidateId,
        candidateUserId: application.candidateUserId,
        candidateCvId: application.candidateCvId,
        fullName: application.candidateFullName,
        headline: 'Backend Developer',
        summary: null,
        location: 'Ha Noi',
        skills: [
          {
            name: 'NestJS',
            level: 'ADVANCED',
            yearsOfExperience: 3,
          },
        ],
      }),
      createApplicationMatchRequest: jest.fn().mockResolvedValue({
        id: 'match-request-1',
        applicationId: application.id,
        status: 'PENDING',
        requestType: 'AUTO_APPLICATION',
      }),
      requestCandidateCvParse: jest.fn().mockResolvedValue({
        id: application.candidateCvId,
        documentId: application.cvDocumentId,
        title: application.cvTitle,
        isDefault: true,
        parseStatus: 'PARSING',
      }),
    };
    applicationEventPublisher = {
      publishApplicationSubmitted: jest.fn().mockResolvedValue(undefined),
      publishApplicationStageChanged: jest.fn().mockResolvedValue(undefined),
      publishApplicationCvViewed: jest.fn().mockResolvedValue(undefined),
    };

    service = new ApplicationService(
      internalClient as unknown as ApplicationInternalClientService,
      applicationEventPublisher as unknown as ApplicationEventPublisher,
      repo as unknown as Repository<Application>,
      progressEventRepo as unknown as Repository<ApplicationProgressEvent>,
    );
  });

  it('creates an application, publishes application.submitted, and queues matching by default', async () => {
    repo.findOne.mockResolvedValue(null);

    const result = await service.create(candidateUser, {
      jobId: application.jobId,
      candidateCvId: application.candidateCvId,
      coverLetter: ' Hello ',
    });

    expect(repo.save).toHaveBeenCalledWith(
      expect.objectContaining({
        jobId: application.jobId,
        candidateUserId: candidateUser.id,
        coverLetter: 'Hello',
        cvFileName: 'CV.pdf',
        cvMimeType: 'application/pdf',
        cvSize: 1234,
        status: ApplicationStage.SUBMITTED,
      }),
    );
    expect(applicationEventPublisher.publishApplicationSubmitted).toHaveBeenCalledWith(
      expect.objectContaining({
        jobId: application.jobId,
        candidateUserId: candidateUser.id,
        candidateAvatarDocumentId: application.candidateAvatarDocumentId,
        companyLogoUrl: application.companyLogoUrl,
      }),
      manager,
    );
    expect(progressEventRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({
        applicationId: application.id,
        step: ApplicationProgressStep.CV_SUBMITTED,
        actorType: ApplicationProgressActorType.CANDIDATE,
        actorUserId: candidateUser.id,
      }),
    );
    expect(progressEventRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({
        applicationId: application.id,
        step: ApplicationProgressStep.CV_RECEIVED,
        actorType: ApplicationProgressActorType.SYSTEM,
        actorUserId: null,
      }),
    );
    expect(result.status).toBe(ApplicationStage.SUBMITTED);
    expect(result.matchScore).toBeNull();
    expect(repo.save).toHaveBeenCalledWith(expect.objectContaining({ autoMatchRequested: true }));
    expect(internalClient.getLatestCvParseResult).toHaveBeenCalledWith(application.candidateCvId);
    expect(internalClient.createApplicationMatchRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        id: application.id,
        requestType: 'AUTO_APPLICATION',
        parsedResume: expect.any(Object),
      }),
    );
    expect(internalClient.requestCandidateCvParse).not.toHaveBeenCalled();
  });

  it('queues automatic matching when apply asks to apply parsed CV to profile', async () => {
    repo.findOne.mockResolvedValue(null);

    await service.create(candidateUser, {
      jobId: application.jobId,
      candidateCvId: application.candidateCvId,
      parse: true,
    });

    expect(repo.save).toHaveBeenCalledWith(expect.objectContaining({ autoMatchRequested: true }));
    expect(internalClient.getLatestCvParseResult).toHaveBeenCalledWith(application.candidateCvId);
    expect(internalClient.createApplicationMatchRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        id: application.id,
        requestType: 'AUTO_APPLICATION',
        parsedResume: expect.any(Object),
      }),
    );
  });

  it('requests profile-applying CV parsing before matching when apply parse is true and CV is not parsed', async () => {
    repo.findOne.mockResolvedValue(null);
    internalClient.getCandidateApplicationSnapshot.mockResolvedValueOnce({
      candidateId: application.candidateId,
      candidateUserId: application.candidateUserId,
      fullName: application.candidateFullName,
      email: application.candidateEmail,
      phone: application.candidatePhone,
      avatarDocumentId: application.candidateAvatarDocumentId,
      candidateCvId: application.candidateCvId,
      cvDocumentId: application.cvDocumentId,
      cvTitle: application.cvTitle,
      cvParseStatus: 'NOT_PARSED',
    });

    await service.create(candidateUser, {
      jobId: application.jobId,
      candidateCvId: application.candidateCvId,
      parse: true,
    });

    expect(internalClient.requestCandidateCvParse).toHaveBeenCalledWith({
      candidateId: application.candidateId,
      candidateCvId: application.candidateCvId,
      requestedByUserId: application.candidateUserId,
      applyToProfile: true,
    });
    expect(internalClient.createApplicationMatchRequest).not.toHaveBeenCalled();
    expect(repo.save).toHaveBeenCalledWith(expect.objectContaining({ cvParseStatus: 'PARSING' }));
  });

  it('requests matching-only CV parsing before matching by default when CV is not parsed', async () => {
    repo.findOne.mockResolvedValue(null);
    internalClient.getCandidateApplicationSnapshot.mockResolvedValueOnce({
      candidateId: application.candidateId,
      candidateUserId: application.candidateUserId,
      fullName: application.candidateFullName,
      email: application.candidateEmail,
      phone: application.candidatePhone,
      avatarDocumentId: application.candidateAvatarDocumentId,
      candidateCvId: application.candidateCvId,
      cvDocumentId: application.cvDocumentId,
      cvTitle: application.cvTitle,
      cvParseStatus: 'NOT_PARSED',
    });

    await service.create(candidateUser, {
      jobId: application.jobId,
      candidateCvId: application.candidateCvId,
    });

    expect(repo.save).toHaveBeenCalledWith(expect.objectContaining({ autoMatchRequested: true }));
    expect(internalClient.requestCandidateCvParse).toHaveBeenCalledWith({
      candidateId: application.candidateId,
      candidateCvId: application.candidateCvId,
      requestedByUserId: application.candidateUserId,
      applyToProfile: false,
    });
    expect(internalClient.createApplicationMatchRequest).not.toHaveBeenCalled();
  });

  it('allows CV document purge when there are no active or recent terminal applications', async () => {
    repo.count.mockResolvedValueOnce(0);
    const qb = {
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getCount: jest.fn().mockResolvedValue(0),
    };
    repo.createQueryBuilder.mockReturnValue(qb);
    repo.findOne.mockResolvedValue({
      ...application,
      status: ApplicationStage.REJECTED,
    } as Application);

    const result = await service.getCvDocumentRetention(
      application.cvDocumentId,
      '2026-01-01T00:00:00.000Z',
    );

    expect(result).toEqual({
      documentId: application.cvDocumentId,
      canDelete: true,
      activeApplicationCount: 0,
      recentTerminalApplicationCount: 0,
      blockingStatus: null,
    });
  });

  it('blocks CV document purge when active applications still use the document', async () => {
    repo.count.mockResolvedValueOnce(1);
    const qb = {
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getCount: jest.fn().mockResolvedValue(0),
    };
    repo.createQueryBuilder.mockReturnValue(qb);
    repo.findOne.mockResolvedValue(application);

    const result = await service.getCvDocumentRetention(
      application.cvDocumentId,
      '2026-01-01T00:00:00.000Z',
    );

    expect(result.canDelete).toBe(false);
    expect(result.activeApplicationCount).toBe(1);
    expect(result.blockingStatus).toBe(ApplicationStage.SUBMITTED);
  });

  it('blocks duplicate active applications', async () => {
    repo.findOne.mockResolvedValue(application);

    await expect(
      service.create(candidateUser, {
        jobId: application.jobId,
        candidateCvId: application.candidateCvId,
      }),
    ).rejects.toMatchObject({ status: 409 });
  });

  it('returns CV download only for recruiter company scope', async () => {
    repo.findOne.mockResolvedValue(application);

    const result = await service.getCompanyCvDownload(recruiterUser, application.id);

    expect(repo.findOne).toHaveBeenCalledWith({
      where: { id: application.id, companyId: recruiterUser.companyId },
    });
    expect(progressEventRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({
        applicationId: application.id,
        step: ApplicationProgressStep.CV_VIEWED,
        actorType: ApplicationProgressActorType.RECRUITER,
        actorUserId: recruiterUser.id,
      }),
    );
    expect(applicationEventPublisher.publishApplicationCvViewed).toHaveBeenCalledWith(
      expect.objectContaining({
        applicationId: application.id,
        candidateUserId: application.candidateUserId,
        viewedByUserId: recruiterUser.id,
      }),
      manager,
    );
    expect(result.url).toBe('https://storage.local/cv');
  });

  it('masks stored legacy scores and heuristic recommendations in recruiter detail', async () => {
    repo.findOne.mockResolvedValue({
      ...application,
      matchScore: 82,
      matchLevel: ApplicationMatchLevel.HIGH,
    });
    internalClient.getLatestApplicationMatchResult.mockResolvedValueOnce({
      id: 'match-result-1',
      matchRequestId: 'match-request-1',
      applicationId: application.id,
      jobId: application.jobId,
      candidateId: application.candidateId,
      candidateCvId: application.candidateCvId,
      status: 'SUCCEEDED',
      totalScore: 82,
      matchLevel: 'HIGH',
      explanation: {
        matchedSkills: ['nestjs'],
        missingSkills: ['redis'],
        recommendation: 'GOOD_FIT',
        decision: 'REVIEW_MANUALLY',
        priority: 'HIGH',
        summary: 'Review the profile before shortlisting.',
        nextActions: ['Review CV details before shortlisting'],
        riskFlags: ['MISSING_REDIS'],
        requirementMatches: [
          {
            requirementId: 'skills/0',
            requirement: 'NestJS',
            requirementSource: 'skill',
            evidenceId: 'skills/0',
            evidence: 'NestJS',
            evidenceSource: 'skill',
            comparisonScore: 100,
            comparisonMethod: 'EXACT',
            score: 100,
            status: 'MATCHED',
          },
        ],
        rankingFeatures: {
          semantic_score: 80,
          skill_score: 90,
          experience_score: 70,
          education_score: 100,
          project_score: 75,
          certification_score: 0,
          location_score: 100,
          level_score: 80,
        },
        featureSchemaVersion: 'candidate-job-v2',
        preprocessingVersion: 'matching-text-v2',
        featureExtractorVersion: 'heuristic-features-v2',
        scoreReferenceDate: '2026-10-08',
        dataOrigin: 'PARSED_CV',
        featureLimitations: ['CERTIFICATION_NOT_SCORED'],
      },
      createdAt: '2026-07-15T00:00:00.000Z',
    });

    const result = await service.getCompanyApplication(recruiterUser, application.id);

    expect(internalClient.getLatestApplicationMatchResult).not.toHaveBeenCalled();
    for (const key of [
      'matchScore',
      'matchLevel',
      'matchRecommendation',
      'matchDecision',
      'matchPriority',
      'matchSummary',
      'matchMatchedSkills',
      'matchMissingSkills',
      'matchNextActions',
      'matchRiskFlags',
      'matchRequirementMatches',
      'matchRankingFeatures',
      'matchModelMetadata',
    ]) {
      expect(result[key as keyof typeof result]).toBeNull();
    }
    expect(result.scoringStatus).toBe('NOT_AVAILABLE');
    expect(repo.save).not.toHaveBeenCalled();
  });

  it('lists company candidates from company-scoped applications', async () => {
    repo.query.mockResolvedValueOnce([{ total: 1 }]).mockResolvedValueOnce([
      {
        candidateId: application.candidateId,
        candidateUserId: application.candidateUserId,
        fullName: application.candidateFullName,
        email: application.candidateEmail,
        phone: application.candidatePhone,
        avatarDocumentId: application.candidateAvatarDocumentId,
        latestApplicationId: application.id,
        latestJobId: application.jobId,
        latestJobTitle: application.jobTitle,
        latestStatus: ApplicationStage.SUBMITTED,
        applicationCount: 2,
        lastAppliedAt: application.submittedAt,
        bestMatchScore: 92,
        bestMatchLevel: ApplicationMatchLevel.EXCELLENT,
        bestMatchedApplicationId: application.id,
        bestMatchedJobId: application.jobId,
        bestMatchedJobTitle: application.jobTitle,
      },
    ]);

    const result = await service.listCompanyCandidates(recruiterUser, {
      page: 1,
      limit: 20,
      skip: 0,
      sortBy: 'lastAppliedAt',
      sortOrder: 'desc',
    } as never);

    expect(repo.query).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining('COUNT(DISTINCT "candidate_id")'),
      [recruiterUser.companyId],
    );
    expect(internalClient.getCandidateMatchingSnapshot).toHaveBeenCalledWith(
      application.candidateId,
    );
    expect(result.data[0]).toEqual(
      expect.objectContaining({
        candidateId: application.candidateId,
        latestJobTitle: application.jobTitle,
        applicationCount: 2,
        bestMatchScore: null,
        headline: 'Backend Developer',
        skills: [
          {
            name: 'NestJS',
            level: 'ADVANCED',
            yearsOfExperience: 3,
          },
        ],
      }),
    );
  });

  it('returns company candidate detail with only company applications', async () => {
    repo.find.mockResolvedValue([
      {
        ...application,
        matchScore: 92,
        matchLevel: ApplicationMatchLevel.EXCELLENT,
      },
    ]);

    const result = await service.getCompanyCandidate(recruiterUser, application.candidateId);

    expect(repo.find).toHaveBeenCalledWith({
      where: {
        companyId: recruiterUser.companyId,
        candidateId: application.candidateId,
      },
      order: { submittedAt: 'DESC', createdAt: 'DESC' },
    });
    expect(result.candidateId).toBe(application.candidateId);
    expect(result.applicationCount).toBe(1);
    expect(result.bestMatchScore).toBeNull();
    expect(result.applications).toHaveLength(1);
  });

  it('allows recruiter to offer an application and publishes stage change snapshot', async () => {
    repo.findOne.mockResolvedValue({ ...application });

    const result = await service.updateCompanyStage(recruiterUser, application.id, {
      status: ApplicationStage.OFFERED,
      note: 'Interview next',
    });

    expect(result.status).toBe(ApplicationStage.OFFERED);
    expect(applicationEventPublisher.publishApplicationStageChanged).toHaveBeenCalledWith(
      expect.objectContaining({
        applicationId: application.id,
        previousStatus: ApplicationStage.SUBMITTED,
        status: ApplicationStage.OFFERED,
        note: 'Interview next',
        companyLogoUrl: application.companyLogoUrl,
        candidateAvatarDocumentId: application.candidateAvatarDocumentId,
      }),
      manager,
    );
    expect(progressEventRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({
        applicationId: application.id,
        step: ApplicationProgressStep.RESPONDED,
        actorType: ApplicationProgressActorType.RECRUITER,
        actorUserId: recruiterUser.id,
        metadata: { status: ApplicationStage.OFFERED },
      }),
    );
  });

  it('returns recruiter application stats for the requested date window', async () => {
    const statusQb = {
      select: jest.fn().mockReturnThis(),
      addSelect: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      groupBy: jest.fn().mockReturnThis(),
      addGroupBy: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      getRawMany: jest
        .fn()
        .mockResolvedValueOnce([
          { status: ApplicationStage.SUBMITTED, count: '2' },
          { status: ApplicationStage.OFFERED, count: '1' },
        ])
        .mockResolvedValueOnce([
          { date: '2026-07-15', status: ApplicationStage.SUBMITTED, count: '2' },
          { date: '2026-07-16', status: ApplicationStage.OFFERED, count: '1' },
        ]),
    };
    repo.createQueryBuilder.mockReturnValue(statusQb);

    const result = await service.getRecruiterStats(recruiterUser, {
      from: '2026-07-15',
      to: '2026-07-16',
    });

    expect(result.total).toBe(3);
    expect(result.byStatus.SUBMITTED).toBe(2);
    expect(result.byStatus.OFFERED).toBe(1);
    expect(result.responseRate).toBe(33);
    expect(result.byDay).toEqual([
      expect.objectContaining({ date: '2026-07-15', submitted: 2 }),
      expect.objectContaining({ date: '2026-07-16', offered: 1 }),
    ]);
  });

  it('preserves historical rows when explicit no-score completion is replayed', async () => {
    const historical = {
      ...application,
      matchScore: 92,
      matchLevel: ApplicationMatchLevel.EXCELLENT,
    };
    repo.findOne.mockResolvedValue(historical);
    for (let replay = 0; replay < 2; replay++) {
      const result = await service.updateMatchSnapshot(application.id, {
        scoringStatus: 'NOT_AVAILABLE',
        matchScore: null,
        matchLevel: null,
      });
      expect(result.matchScore).toBeNull();
      expect(result.matchLevel).toBeNull();
    }
    expect(historical.matchScore).toBe(92);
    expect(repo.save).not.toHaveBeenCalled();
  });

  it.each([
    { matchScore: 92 },
    { matchScore: null, matchLevel: null },
    { scoringStatus: 'NOT_AVAILABLE', matchScore: 0, matchLevel: null },
    { scoringStatus: 'NOT_AVAILABLE', matchScore: null },
  ])('rejects retired or incomplete snapshot contract %j', async (dto) => {
    repo.findOne.mockResolvedValue({ ...application });
    await expect(service.updateMatchSnapshot(application.id, dto as never)).rejects.toMatchObject({
      status: 400,
    });
    expect(repo.save).not.toHaveBeenCalled();
  });

  it.each([{ matchLevel: 'HIGH' }, { minMatchScore: 0 }, { sortBy: 'matchScore' }])(
    'rejects application score dependence before querying %j',
    async (query) => {
      await expect(service.listCompany(recruiterUser, query as never)).rejects.toMatchObject({
        status: 400,
      });
      expect(repo.createQueryBuilder).not.toHaveBeenCalled();
    },
  );

  it.each([{ matchLevel: 'HIGH' }, { minMatchScore: 0 }, { sortBy: 'bestMatchScore' }])(
    'rejects candidate score dependence before querying %j',
    async (query) => {
      await expect(
        service.listCompanyCandidates(recruiterUser, query as never),
      ).rejects.toMatchObject({ status: 400 });
      expect(repo.query).not.toHaveBeenCalled();
    },
  );

  describe('matching status completion identity', () => {
    const result = {
      id: 'result-1',
      matchRequestId: 'request-1',
      applicationId: application.id,
      jobId: application.jobId,
      candidateId: application.candidateId,
      candidateCvId: application.candidateCvId,
      status: 'SUCCEEDED',
      createdAt: '2026-10-25T00:00:00Z',
      scoringStatus: 'NOT_AVAILABLE',
      totalScore: null,
      matchLevel: null,
      explanation: { secretSnapshot: 'must not leak' },
    };
    it('returns null when no latest result exists', async () => {
      repo.findOne.mockResolvedValue({ ...application });
      expect(
        await service.getCompanyApplicationMatchingStatus(recruiterUser, application.id),
      ).toBeNull();
    });
    it.each(['SUCCEEDED', 'FAILED'])(
      'allowlists %s completion and retains request correlation',
      async (status) => {
        repo.findOne.mockResolvedValue({ ...application });
        internalClient.getLatestApplicationMatchResult.mockResolvedValue({ ...result, status });
        expect(
          await service.getCompanyApplicationMatchingStatus(recruiterUser, application.id),
        ).toEqual({
          schemaVersion: 'matching-status-v1',
          applicationId: application.id,
          jobId: application.jobId,
          candidateId: application.candidateId,
          candidateCvId: application.candidateCvId,
          resultId: 'result-1',
          matchRequestId: 'request-1',
          status,
          createdAt: result.createdAt,
          scoringStatus: 'NOT_AVAILABLE',
        });
      },
    );
    it.each([
      { applicationId: 'other' },
      { jobId: 'other' },
      { candidateId: 'other' },
      { candidateCvId: 'other' },
      { scoringStatus: undefined },
      { totalScore: 0 },
      { matchLevel: 'LOW' },
      { status: 'PROCESSING' },
      { matchRequestId: undefined },
      { matchRequestId: '' },
      { createdAt: 'invalid' },
      { createdAt: null },
    ])('fails closed for mismatched identity or malformed result %j', async (change) => {
      repo.findOne.mockResolvedValue({ ...application });
      internalClient.getLatestApplicationMatchResult.mockResolvedValue({ ...result, ...change });
      await expect(
        service.getCompanyApplicationMatchingStatus(recruiterUser, application.id),
      ).rejects.toMatchObject({ status: 503 });
    });
    it('does not call matching for an application outside the company', async () => {
      repo.findOne.mockResolvedValue(null);
      await expect(
        service.getCompanyApplicationMatchingStatus(recruiterUser, application.id),
      ).rejects.toMatchObject({ status: 404 });
      expect(internalClient.getLatestApplicationMatchResult).not.toHaveBeenCalled();
    });
  });

  it('requests recruiter manual matching immediately when CV is parsed', async () => {
    repo.findOne.mockResolvedValue({ ...application });

    const result = await service.requestCompanyApplicationMatch(recruiterUser, application.id);

    expect(result).toEqual(expect.objectContaining({ id: 'match-request-1' }));
    expect(internalClient.getLatestCvParseResult).toHaveBeenCalledWith(application.candidateCvId);
    expect(internalClient.createApplicationMatchRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        id: application.id,
        requestType: 'RECRUITER_MANUAL',
        requestedByUserId: recruiterUser.id,
        parsedResume: expect.any(Object),
      }),
    );
  });

  it('lets recruiter manual matching trigger parse first when CV is not parsed', async () => {
    repo.findOne.mockResolvedValue({ ...application, cvParseStatus: 'NOT_PARSED' });

    const result = await service.requestCompanyApplicationMatch(recruiterUser, application.id);

    expect(result).toEqual({
      id: null,
      applicationId: application.id,
      status: 'WAITING_FOR_CV_PARSE',
      requestType: 'RECRUITER_MANUAL',
    });
    expect(internalClient.requestCandidateCvParse).toHaveBeenCalledWith({
      candidateId: application.candidateId,
      candidateCvId: application.candidateCvId,
      requestedByUserId: recruiterUser.id,
      applyToProfile: false,
    });
    expect(internalClient.createApplicationMatchRequest).not.toHaveBeenCalled();
  });

  it('rejects a saved parse result for a different document before enqueueing AI1', async () => {
    repo.findOne.mockResolvedValue({ ...application, cvParseStatus: 'PARSED' });
    internalClient.getLatestCvParseResult.mockResolvedValueOnce({
      candidateId: application.candidateId,
      candidateCvId: application.candidateCvId,
      documentId: 'different-document',
    });

    await expect(
      service.requestCompanyApplicationMatch(recruiterUser, application.id),
    ).rejects.toMatchObject({ status: 409 });
    expect(internalClient.createApplicationMatchRequest).not.toHaveBeenCalled();
  });

  it('forces CV parsing when application says parsed but parsed result is missing', async () => {
    repo.findOne.mockResolvedValue({ ...application, cvParseStatus: 'PARSED' });
    internalClient.getLatestCvParseResult.mockRejectedValueOnce(
      new HttpException(
        {
          success: false,
          error: {
            code: ERROR_CODES.COMMON.NOT_FOUND,
            message: 'Parsed CV result not found',
          },
        },
        400,
      ),
    );

    const result = await service.requestCompanyApplicationMatch(recruiterUser, application.id);

    expect(result).toEqual({
      id: null,
      applicationId: application.id,
      status: 'WAITING_FOR_CV_PARSE',
      requestType: 'RECRUITER_MANUAL',
    });
    expect(internalClient.requestCandidateCvParse).toHaveBeenCalledWith({
      candidateId: application.candidateId,
      candidateCvId: application.candidateCvId,
      requestedByUserId: recruiterUser.id,
      applyToProfile: false,
      force: true,
    });
    expect(repo.save).toHaveBeenCalledWith(expect.objectContaining({ cvParseStatus: 'PARSING' }));
    expect(internalClient.createApplicationMatchRequest).not.toHaveBeenCalled();
  });

  it('updates application CV parse status and queues matching when cv.parsed arrives for opted-in applications', async () => {
    repo.find.mockResolvedValue([
      { ...application, cvParseStatus: 'PARSING', autoMatchRequested: true },
    ]);

    await service.handleCvParsedForMatching({
      candidateCvId: application.candidateCvId,
      normalizedPayload: parsedResume,
    });

    expect(repo.save).toHaveBeenCalledWith(expect.objectContaining({ cvParseStatus: 'PARSED' }));
    expect(internalClient.createApplicationMatchRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        id: application.id,
        requestType: 'AUTO_APPLICATION',
        parsedResume,
      }),
    );
  });

  it('does not queue matching when cv.parsed arrives for applications that did not opt in', async () => {
    repo.find.mockResolvedValue([]);

    await service.handleCvParsedForMatching({
      candidateCvId: application.candidateCvId,
      normalizedPayload: parsedResume,
    });

    expect(repo.find).toHaveBeenCalledWith({
      where: {
        candidateCvId: application.candidateCvId,
        status: expect.any(Object),
        autoMatchRequested: true,
      },
      order: { submittedAt: 'ASC' },
    });
    expect(internalClient.createApplicationMatchRequest).not.toHaveBeenCalled();
  });

  it('requeues matching for already-scored opted-in active applications when CV is parsed again', async () => {
    repo.find.mockResolvedValue([
      { ...application, cvParseStatus: 'PARSED', matchScore: 72, autoMatchRequested: true },
    ]);

    await service.handleCvParsedForMatching({
      candidateCvId: application.candidateCvId,
      normalizedPayload: parsedResume,
    });

    expect(repo.find).toHaveBeenCalledWith({
      where: {
        candidateCvId: application.candidateCvId,
        status: expect.any(Object),
        autoMatchRequested: true,
      },
      order: { submittedAt: 'ASC' },
    });
    expect(internalClient.createApplicationMatchRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        id: application.id,
        requestType: 'AUTO_APPLICATION',
        parsedResume,
      }),
    );
  });

  it('marks waiting opted-in application matching as failed when cv.parse-failed arrives', async () => {
    repo.find.mockResolvedValue([
      { ...application, cvParseStatus: 'PARSING', autoMatchRequested: true },
    ]);

    await service.handleCvParseFailedForMatching({
      candidateCvId: application.candidateCvId,
      errorMessage: 'Unable to parse document',
    });

    expect(repo.find).toHaveBeenCalledWith({
      where: {
        candidateCvId: application.candidateCvId,
        status: expect.any(Object),
        cvParseStatus: 'PARSING',
        autoMatchRequested: true,
      },
      order: { submittedAt: 'ASC' },
    });
    expect(repo.save).toHaveBeenCalledWith(expect.objectContaining({ cvParseStatus: 'FAILED' }));
    expect(internalClient.createApplicationMatchRequest).not.toHaveBeenCalled();
  });

  it('cancels active applications when a job is closed', async () => {
    repo.find.mockResolvedValue([{ ...application }]);

    await service.handleJobClosed({
      jobId: application.jobId,
      companyId: application.companyId,
      reason: 'Position filled',
      closedAt: '2026-07-16T00:00:00.000Z',
    });

    expect(repo.find).toHaveBeenCalledWith({
      where: {
        jobId: application.jobId,
        status: expect.any(Object),
      },
    });
    expect(repo.save).toHaveBeenCalledWith(
      expect.objectContaining({
        status: ApplicationStage.CANCELLED,
        statusNote: 'Position filled',
        cancelledAt: expect.any(Date),
      }),
    );
    expect(applicationEventPublisher.publishApplicationStageChanged).toHaveBeenCalledWith(
      expect.objectContaining({
        applicationId: application.id,
        previousStatus: ApplicationStage.SUBMITTED,
        status: ApplicationStage.CANCELLED,
      }),
      manager,
    );
    expect(progressEventRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({
        applicationId: application.id,
        step: ApplicationProgressStep.CANCELLED,
        actorType: ApplicationProgressActorType.SYSTEM,
        actorUserId: null,
      }),
    );
  });

  it('syncs candidate display snapshot without touching submitted CV snapshot', async () => {
    await service.syncCandidateProfileSnapshot({
      candidateId: application.candidateId,
      candidateUserId: application.candidateUserId,
      fullName: 'New Name',
      email: 'new@nexhire.vn',
      phone: '0909000000',
      avatarDocumentId: '99999999-9999-9999-9999-999999999999',
    });

    expect(repo.update).toHaveBeenCalledWith(
      { candidateUserId: application.candidateUserId },
      {
        candidateFullName: 'New Name',
        candidateEmail: 'new@nexhire.vn',
        candidatePhone: '0909000000',
        candidateAvatarDocumentId: '99999999-9999-9999-9999-999999999999',
      },
    );
  });

  it('checks company ownership before reading the AI2 pool', async () => {
    repo.findOne.mockResolvedValueOnce(null);
    await expect(
      service.getCompanyApplicationAi2Pool(recruiterUser, application.id),
    ).rejects.toThrow();
    expect(repo.find).not.toHaveBeenCalled();
  });

  it('rejects candidate access to the AI2 pool', async () => {
    await expect(
      service.getCompanyApplicationAi2Pool(candidateUser, application.id),
    ).rejects.toThrow();
    expect(repo.find).not.toHaveBeenCalled();
  });

  it('checks recruiter identity and job ownership before loading rankings by job', async () => {
    await expect(
      service.getCompanyJobApplicationRankings(candidateUser, application.jobId),
    ).rejects.toMatchObject({ status: 403 });
    expect(internalClient.getJobApplicationSnapshot).not.toHaveBeenCalled();

    internalClient.getJobApplicationSnapshot.mockResolvedValueOnce({
      id: application.jobId,
      companyId: 'foreign-company',
    });
    await expect(
      service.getCompanyJobApplicationRankings(recruiterUser, application.jobId),
    ).rejects.toMatchObject({ status: 404 });
    expect(repo.find).not.toHaveBeenCalled();
    expect(internalClient.getApplicationAi2Pool).not.toHaveBeenCalled();
  });

  it('returns an empty ranking for an owned job without requiring a selected application', async () => {
    repo.find.mockResolvedValueOnce([]);
    await expect(
      service.getCompanyJobApplicationRankings(recruiterUser, application.jobId),
    ).resolves.toMatchObject({
      status: 'UNAVAILABLE',
      reason: 'NEED_MORE_APPLICATIONS',
      requestedCount: 0,
      items: [],
    });
    expect(repo.findOne).not.toHaveBeenCalled();
    expect(repo.find).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          jobId: application.jobId,
          companyId: application.companyId,
        }),
      }),
    );
    expect(internalClient.getApplicationAi2Pool).not.toHaveBeenCalled();
  });

  it('checks ownership before reading experimental AI2 scores', async () => {
    repo.findOne.mockResolvedValueOnce(null);
    await expect(
      service.getCompanyApplicationAi2Demo(recruiterUser, application.id),
    ).rejects.toThrow();
    expect(internalClient.getLatestApplicationAi2Demo).not.toHaveBeenCalled();
  });

  it('rejects candidate access to experimental AI2 scores', async () => {
    await expect(
      service.getCompanyApplicationAi2Demo(candidateUser, application.id),
    ).rejects.toThrow();
    expect(internalClient.getLatestApplicationAi2Demo).not.toHaveBeenCalled();
  });

  it('rejects an AI2 response for a different application', async () => {
    repo.findOne.mockResolvedValueOnce(application);
    internalClient.getLatestApplicationAi2Demo.mockResolvedValueOnce({
      schemaVersion: 'ai2-demo-score-v1',
      applicationId: 'foreign',
    });
    await expect(
      service.getCompanyApplicationAi2Demo(recruiterUser, application.id),
    ).rejects.toThrow();
  });

  const ai2Ready = () => ({
    schemaVersion: 'ai2-demo-score-v1',
    applicationId: application.id,
    jobId: application.jobId,
    candidateId: application.candidateId,
    candidateCvId: application.candidateCvId,
    resultId: 'saved-result',
    status: 'READY',
    sourceFreshness: 'CURRENT_CV_REVALIDATED_AT_CHECK_TIME',
    currentCvRevalidated: true,
    sourceCheckedAt: '2026-11-18T06:00:00Z',
    score: -1.2,
    scoreMeaning: 'RELATIVE_RANKING_SCORE',
    experimental: true,
    rankingPosition: null,
    automaticallyReject: false,
    hiringDecision: null,
    attributionStatus: 'UNAVAILABLE',
    modelVersion: 'ai2-demo-xgb-observed-v1:5c0c5e3d4e81',
    jobSnapshotSha256: 'a'.repeat(64),
    candidateSnapshotSha256: 'b'.repeat(64),
    referenceDate: '2026-10-18',
  });

  it('returns only allowlisted AI2 score fields', async () => {
    repo.findOne.mockResolvedValueOnce(application);
    internalClient.getLatestApplicationAi2Demo.mockResolvedValueOnce({
      ...ai2Ready(),
      privateSource: 'secret',
    });
    const result = await service.getCompanyApplicationAi2Demo(recruiterUser, application.id);
    expect(result?.score).toBe(-1.2);
    expect(result).not.toHaveProperty('privateSource');
  });

  it('AI2 current query-plan scores require the same current HR-confirmed plan and keep historical unbound scores out of current plans', async () => {
    const plan = {
      status: 'HR_CONFIRMED',
      current_job_snapshot_sha256: 'a'.repeat(64),
      content_sha256: 'c'.repeat(64),
      plan: {
        schema_version: 'jd-source-query-v2',
        job_id: application.jobId,
        approval: { origin: 'authenticated_hr' },
      },
    };
    const v2 = {
      ...ai2Ready(),
      inputContract: 'M1_REQUIREMENT_OBSERVATIONS_V1',
      planSchemaVersion: 'jd-source-query-v2',
      planContentSha256: 'c'.repeat(64),
    };
    for (const [value, current, expected] of [
      [v2, plan, 'READY'],
      [v2, { ...plan, content_sha256: 'd'.repeat(64) }, 'UNAVAILABLE'],
      [v2, { ...plan, status: 'DRAFT' }, 'UNAVAILABLE'],
      [ai2Ready(), plan, 'UNAVAILABLE'],
      [
        ai2Ready(),
        { ...plan, plan: { ...plan.plan, schema_version: 'jd-fixed-requirements-v1' } },
        'UNAVAILABLE',
      ],
    ] as const) {
      repo.findOne.mockResolvedValueOnce(application);
      internalClient.getLatestApplicationAi2Demo.mockResolvedValueOnce(value);
      internalClient.getCurrentAi2JobPlan.mockResolvedValueOnce(current);
      const result = await service.getCompanyApplicationAi2Demo(recruiterUser, application.id);
      expect(result?.status).toBe(expected);
      if (expected === 'UNAVAILABLE') {
        expect(result?.score).toBeNull();
        expect(result).not.toHaveProperty('modelVersion');
      } else
        expect(result).toMatchObject({
          inputContract: v2.inputContract,
          planSchemaVersion: 'jd-source-query-v2',
          planContentSha256: 'c'.repeat(64),
        });
    }
  });

  it('AI2 all-or-none pool refuses inactive/missing-self, duplicate candidates, unparsed CV or oversized eligible sets before upstream scoring', async () => {
    repo.findOne.mockResolvedValueOnce({ ...application, status: ApplicationStage.REJECTED });
    await expect(
      service.getCompanyApplicationAi2Pool(recruiterUser, application.id),
    ).rejects.toMatchObject({ status: 409 });
    const other = {
      ...application,
      id: 'other',
      candidateId: 'other-candidate',
      candidateCvId: 'other-cv',
    };
    for (const [rows, reason] of [
      [
        [application, { ...other, candidateId: application.candidateId }],
        'DUPLICATE_APPLICATION_OR_CANDIDATE',
      ],
      [[application, { ...other, cvParseStatus: 'FAILED' }], 'RESULTS_NOT_READY'],
    ] as const) {
      repo.findOne.mockResolvedValueOnce(application);
      repo.find.mockResolvedValueOnce(rows);
      expect(
        await service.getCompanyApplicationAi2Pool(recruiterUser, application.id),
      ).toMatchObject({ status: 'UNAVAILABLE', reason, items: [] });
    }
    for (const [rows, status] of [
      [[], 400],
      [[other], 409],
      [
        Array.from({ length: 51 }, (_, i) =>
          i === 0 ? application : { ...other, id: 'a' + i, candidateId: 'c' + i },
        ),
        400,
      ],
    ] as const) {
      repo.findOne.mockResolvedValueOnce(application);
      repo.find.mockResolvedValueOnce(rows);
      await expect(
        service.getCompanyApplicationAi2Pool(recruiterUser, application.id),
      ).rejects.toMatchObject({ status });
    }
    expect(internalClient.getApplicationAi2Pool).not.toHaveBeenCalled();
  });

  it('AI2 complete eligible pool binds current plan for every item and fails closed when plan inspection is unavailable', async () => {
    const other = {
      ...application,
      id: 'other',
      candidateId: 'other-candidate',
      candidateCvId: 'other-cv',
    };
    const payload = {
      schemaVersion: 'ai2-demo-pool-v1',
      experimental: true,
      automaticallyReject: false,
      hiringDecision: null,
      status: 'READY',
      sourceFreshness: 'CURRENT_CV_REVALIDATED_AT_CHECK_TIME',
      currentCvRevalidated: true,
      sourceCheckedAt: '2026-11-18T06:00:00Z',
      requestedCount: 2,
      comparedCount: 2,
      jobId: application.jobId,
      modelVersion: ai2Ready().modelVersion,
      jobSnapshotSha256: 'a'.repeat(64),
      referenceDate: '2026-10-18',
      tiePolicy: 'EQUAL_SCORE_SHARED_RANK',
      inputContract: 'M1_REQUIREMENT_OBSERVATIONS_V1',
      planSchemaVersion: 'jd-source-query-v2',
      planContentSha256: 'c'.repeat(64),
      items: [application, other].map((row, i) => ({
        applicationId: row.id,
        candidateId: row.candidateId,
        candidateCvId: row.candidateCvId,
        resultId: 'r' + i,
        rankingPosition: i + 1,
      })),
    };
    const plan = {
      status: 'HR_CONFIRMED',
      current_job_snapshot_sha256: 'a'.repeat(64),
      content_sha256: 'c'.repeat(64),
      plan: {
        schema_version: 'jd-source-query-v2',
        job_id: application.jobId,
        approval: { origin: 'authenticated_hr' },
      },
    };
    repo.find.mockResolvedValueOnce([application, other]);
    internalClient.getApplicationAi2Pool.mockResolvedValueOnce(payload);
    internalClient.getCurrentAi2JobPlan.mockResolvedValueOnce(plan);
    expect(
      await service.getCompanyJobApplicationRankings(recruiterUser, application.jobId),
    ).toMatchObject({ status: 'READY', comparedCount: 2, planContentSha256: 'c'.repeat(64) });
    expect(repo.findOne).not.toHaveBeenCalled();
    expect(internalClient.getApplicationAi2Pool).toHaveBeenCalledWith(application.jobId, [
      application.id,
      other.id,
    ]);
    repo.findOne.mockResolvedValueOnce(application);
    repo.find.mockResolvedValueOnce([application, other]);
    internalClient.getApplicationAi2Pool.mockResolvedValueOnce(payload);
    internalClient.getCurrentAi2JobPlan.mockRejectedValueOnce(new Error('unavailable'));
    expect(await service.getCompanyApplicationAi2Pool(recruiterUser, application.id)).toMatchObject(
      { status: 'UNAVAILABLE', reason: 'CURRENT_PLAN_UNAVAILABLE', comparedCount: 0, items: [] },
    );
  });

  it.each([
    ['SOURCE_QUERY_V2_FEATURES_NOT_SUPPORTED', 'SOURCE_QUERY_V2_FEATURES_NOT_SUPPORTED'],
    ['STORED_INPUT_OR_ASSESSMENT_INCOMPATIBLE', 'STORED_INPUT_OR_ASSESSMENT_INCOMPATIBLE'],
    ['private/path/or/input', undefined],
  ])('only forwards safe unavailable AI2 reason %s', async (reason, expected) => {
    repo.findOne.mockResolvedValueOnce(application);
    internalClient.getLatestApplicationAi2Demo.mockResolvedValueOnce({
      ...ai2Ready(),
      status: 'UNAVAILABLE',
      score: null,
      reason,
    });
    const result = await service.getCompanyApplicationAi2Demo(recruiterUser, application.id);
    expect(result?.reason).toBe(expected);
    expect(result?.score).toBeNull();
    expect(result?.rankingPosition).toBeNull();
  });

  it.each([
    { modelVersion: 'other' },
    { referenceDate: '2026-02-30' },
    { jobSnapshotSha256: '' },
    { score: Infinity },
    { resultId: '' },
  ])('rejects malformed AI2 READY metadata %j', async (mutation) => {
    repo.findOne.mockResolvedValueOnce(application);
    internalClient.getLatestApplicationAi2Demo.mockResolvedValueOnce({
      ...ai2Ready(),
      ...mutation,
    });
    await expect(
      service.getCompanyApplicationAi2Demo(recruiterUser, application.id),
    ).rejects.toThrow();
  });

  it('checks company ownership before reading HR evidence', async () => {
    repo.findOne.mockResolvedValueOnce(null);
    await expect(
      service.getCompanyApplicationHrReview(recruiterUser, application.id),
    ).rejects.toThrow();
    expect(repo.findOne).toHaveBeenCalledWith({
      where: { id: application.id, companyId: recruiterUser.companyId },
    });
    expect(internalClient.getLatestApplicationHrReview).not.toHaveBeenCalled();
  });

  it('rejects candidate access to recruiter HR evidence', async () => {
    await expect(
      service.getCompanyApplicationHrReview(candidateUser, application.id),
    ).rejects.toThrow();
    expect(internalClient.getLatestApplicationHrReview).not.toHaveBeenCalled();
  });

  it('returns null for a company-owned application with no matching result yet', async () => {
    repo.findOne.mockResolvedValueOnce(application);
    expect(await service.getCompanyApplicationHrReview(recruiterUser, application.id)).toBeNull();
  });

  it('does not expose baseline diagnostics through the recruiter HR endpoint', async () => {
    repo.findOne.mockResolvedValueOnce(application);
    internalClient.getLatestApplicationHrReview.mockResolvedValueOnce({
      schemaVersion: 'hr-review-v1',
      applicationId: application.id,
      jobId: application.jobId,
      candidateId: application.candidateId,
      candidateCvId: application.candidateCvId,
      candidateSupportVerified: false,
      automaticallyReject: false,
      overallFitScore: null,
      hiringDecision: null,
      rankingPosition: null,
      baselineDiagnostics: { totalScore: 87.6, decision: 'SHORTLIST' },
      isTrainingLabel: false,
      requirements: [],
    });
    const result = await service.getCompanyApplicationHrReview(recruiterUser, application.id);
    expect(result!.baselineDiagnostics).toBeNull();
    expect(result!.overallFitScore).toBeNull();
  });

  it('rejects a review bound to another CV or containing a confirmed candidate decision', async () => {
    for (const change of [
      { candidateCvId: 'another-cv' },
      { candidateSupportVerified: true },
      { hiringDecision: 'SHORTLIST' },
    ]) {
      repo.findOne.mockResolvedValueOnce(application);
      internalClient.getLatestApplicationHrReview.mockResolvedValueOnce({
        schemaVersion: 'hr-review-v1',
        applicationId: application.id,
        jobId: application.jobId,
        candidateId: application.candidateId,
        candidateCvId: application.candidateCvId,
        candidateSupportVerified: false,
        automaticallyReject: false,
        overallFitScore: null,
        hiringDecision: null,
        rankingPosition: null,
        ...change,
      });
      await expect(
        service.getCompanyApplicationHrReview(recruiterUser, application.id),
      ).rejects.toThrow();
    }
  });
});
