import { HttpService } from '@nestjs/axios';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { UserRole } from '@nexhire/shared';
import { of } from 'rxjs';
import { CandidateCv } from '../entities/candidate-cv.entity';
import { CandidateProfile } from '../entities/candidate-profile.entity';
import { CandidateCvParseStatus } from '../entities/candidate.enum';
import { JobRecommendationsService } from '../job-recommendations.service';

describe('JobRecommendationsService', () => {
  let service: JobRecommendationsService;
  let profilesRepo: { findOne: jest.Mock };
  let cvsRepo: { findOne: jest.Mock };
  let httpService: { get: jest.Mock; post: jest.Mock };

  const userId = '11111111-1111-4111-8111-111111111111';
  const profileId = '22222222-2222-4222-8222-222222222222';
  const cvId = '33333333-3333-4333-8333-333333333333';
  const docId = '44444444-4444-4444-8444-444444444444';
  const parseId = '55555555-5555-4555-8555-555555555555';
  const javaJobId = '66666666-6666-4666-8666-666666666666';
  const nodeJobId = '77777777-7777-4777-8777-777777777777';

  beforeEach(async () => {
    profilesRepo = { findOne: jest.fn() };
    cvsRepo = { findOne: jest.fn() };
    httpService = { get: jest.fn(), post: jest.fn() };

    const moduleRef = await Test.createTestingModule({
      providers: [
        JobRecommendationsService,
        { provide: getRepositoryToken(CandidateProfile), useValue: profilesRepo },
        { provide: getRepositoryToken(CandidateCv), useValue: cvsRepo },
        { provide: HttpService, useValue: httpService },
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn((key: string) => {
              const map: Record<string, unknown> = {
                'candidateService.services.cvParsingService': 'http://localhost:3006',
                'candidateService.services.jobService': 'http://localhost:3004',
                'candidateService.services.matchingService': 'http://localhost:3007',
                'candidateService.internalServiceToken': 'test-token',
                'candidateService.recommendations.semanticEnabled': false,
              };
              return map[key];
            }),
          },
        },
      ],
    }).compile();

    service = moduleRef.get(JobRecommendationsService);
  });

  it('ranks Node.js/TypeScript job above Java/Spring Boot for a Node.js CV in lexical mode', async () => {
    const cvRecord = {
      id: cvId,
      candidateId: profileId,
      documentId: docId,
      parseStatus: CandidateCvParseStatus.PARSED,
      parsedAt: new Date('2026-11-04T00:00:00Z'),
      documentDeletedAt: null,
    };
    profilesRepo.findOne.mockResolvedValue({ id: profileId, userId });
    cvsRepo.findOne.mockResolvedValue(cvRecord);

    const parsedPayload = {
      id: parseId,
      candidateId: profileId,
      candidateCvId: cvId,
      documentId: docId,
      normalizedPayload: {
        profile: {
          headline: 'Backend Developer (Node.js / Express)',
          summary:
            'Experienced software engineer building reliable APIs, services, platforms and database systems.',
        },
        skills: [{ name: 'Node.js' }, { name: 'Express' }, { name: 'PostgreSQL' }],
        experiences: [
          {
            position: 'Backend Engineer',
            description: 'Design and develop scalable application services with Node.js and REST.',
          },
        ],
        educations: [],
        certifications: [],
        projects: [],
      },
    };

    const javaJob = {
      id: javaJobId,
      title: 'Backend Software Engineer — Java / Spring Boot',
      companyName: 'NexHire Tech',
      location: 'Ho Chi Minh City',
      workingType: 'HYBRID',
      experienceLevel: 'MIDDLE',
      publishedAt: '2026-11-02T00:00:00Z',
      skills: ['Java', 'Spring Boot', 'PostgreSQL'],
      requirements:
        'Strong experience in building reliable software applications, APIs, services and platforms.',
      description:
        'Design, code, and manage reliable backend systems with good engineering skills.',
    };

    const nodeJob = {
      id: nodeJobId,
      title: 'Backend Engineer — Node.js / TypeScript',
      companyName: 'NexHire Tech',
      location: 'Ho Chi Minh City',
      workingType: 'HYBRID',
      experienceLevel: 'MIDDLE',
      publishedAt: '2026-11-01T00:00:00Z',
      skills: ['Node.js', 'TypeScript', 'Express', 'PostgreSQL'],
      requirements: 'Build backend services with Node.js and Express.',
      description: 'Develop Node.js services.',
    };

    const pool = {
      schemaVersion: 'public-recommendation-pool-v1',
      limit: 100,
      truncated: false,
      items: [javaJob, nodeJob],
    };

    httpService.get
      .mockReturnValueOnce(of({ data: { success: true, data: parsedPayload } }))
      .mockReturnValueOnce(of({ data: { success: true, data: pool } }))
      .mockReturnValueOnce(of({ data: { success: true, data: pool } }));

    const result = await service.recommend({ id: userId, role: UserRole.CANDIDATE }, cvId, {
      limit: 10,
    });

    expect(result.status).toBe('READY');
    expect(result.items).toHaveLength(2);
    expect(result.items[0].job.id).toBe(nodeJobId);
    expect(result.items[1].job.id).toBe(javaJobId);
  });
});
