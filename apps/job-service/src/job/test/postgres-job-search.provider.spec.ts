import { JobStatus } from '@nexhire/shared';
import { Repository, SelectQueryBuilder } from 'typeorm';
import { DocumentClientService } from '../../document-client/document-client.service';
import { JobSearchSort, PublicJobQueryDto } from '../dto/job-query.dto';
import { Job } from '../entities/job.entity';
import { JobSearchTextService } from '../search/job-search-text.service';
import { PostgresJobSearchProvider } from '../search/postgres-job-search.provider';

function createMockQueryBuilder(results: Array<[Job[], number]>) {
  const calls = {
    where: [] as Array<[string, Record<string, unknown> | undefined]>,
    andWhere: [] as Array<[unknown, Record<string, unknown> | undefined]>,
    addSelect: [] as Array<[string, string | undefined]>,
    orderBy: [] as Array<[string, string | undefined, string | undefined]>,
    addOrderBy: [] as Array<[string, string | undefined, string | undefined]>,
    setParameters: [] as Array<Record<string, unknown>>,
  };

  let callIndex = 0;

  const makeQb = () => {
    const qb: Record<string, jest.Mock> = {
      where: jest.fn((sql: string, params?: Record<string, unknown>) => {
        calls.where.push([sql, params]);
        return qb;
      }),
      andWhere: jest.fn((sql: unknown, params?: Record<string, unknown>) => {
        calls.andWhere.push([sql, params]);
        return qb;
      }),
      addSelect: jest.fn((sql: string, alias?: string) => {
        calls.addSelect.push([sql, alias]);
        return qb;
      }),
      setParameters: jest.fn((params: Record<string, unknown>) => {
        calls.setParameters.push(params);
        return qb;
      }),
      orderBy: jest.fn((expr: string, dir?: string, nulls?: string) => {
        calls.orderBy.push([expr, dir, nulls]);
        return qb;
      }),
      addOrderBy: jest.fn((expr: string, dir?: string, nulls?: string) => {
        calls.addOrderBy.push([expr, dir, nulls]);
        return qb;
      }),
      skip: jest.fn(() => qb),
      take: jest.fn(() => qb),
      getManyAndCount: jest.fn(async () => {
        const current = results[Math.min(callIndex, results.length - 1)];
        callIndex += 1;
        return current;
      }),
    };
    return qb as unknown as SelectQueryBuilder<Job>;
  };

  return { makeQb, calls, getCallCount: () => callIndex };
}

function buildJob(overrides: Partial<Job> = {}): Job {
  return {
    id: 'job-1',
    companyId: 'company-1',
    companyName: 'NexHire Tech',
    companyLogoUrl: 'https://fallback.example/logo.png',
    companyLogoDocumentId: 'doc-logo-1',
    title: 'Backend Engineer',
    skills: ['Node.js', 'PostgreSQL'],
    categoryId: null,
    employmentType: null,
    workingType: null,
    experienceLevel: null,
    location: 'Ho Chi Minh',
    salaryMin: 20000000,
    salaryMax: 35000000,
    salaryCurrency: 'VND',
    isSalaryVisible: true,
    deadline: null,
    publishedAt: new Date('2026-01-01T00:00:00Z'),
    status: JobStatus.PUBLISHED,
    ...overrides,
  } as Job;
}

describe('PostgresJobSearchProvider', () => {
  let searchTextService: JobSearchTextService;
  let documentClientService: { createDownloadUrl: jest.Mock };

  beforeEach(() => {
    searchTextService = new JobSearchTextService();
    documentClientService = {
      createDownloadUrl: jest.fn(async (id: string) => ({
        url: `https://cdn.example/${id}.png`,
      })),
    };
  });

  const makeQuery = (overrides: Partial<PublicJobQueryDto> = {}): PublicJobQueryDto => {
    const dto = new PublicJobQueryDto();
    dto.page = 1;
    dto.limit = 10;
    Object.assign(dto, overrides);
    return dto;
  };

  it('returns empty result without hitting DB when q contains only punctuation', async () => {
    const { makeQb, getCallCount } = createMockQueryBuilder([[[buildJob()], 1]]);
    const jobRepo = { createQueryBuilder: jest.fn(makeQb) } as unknown as Repository<Job>;
    const provider = new PostgresJobSearchProvider(
      searchTextService,
      documentClientService as unknown as DocumentClientService,
      jobRepo,
    );

    const res = await provider.searchPublicJobs(makeQuery({ q: '!!! ???' }));

    expect(res.data).toEqual([]);
    expect(res.meta.total).toBe(0);
    expect(getCallCount()).toBe(0);
  });

  it('uses AND tsquery first and falls back to OR then fuzzy when no matches found', async () => {
    const matchedJob = buildJob({ id: 'job-fuzzy', title: 'React Engineer' });
    const { makeQb, calls, getCallCount } = createMockQueryBuilder([
      [[], 0], // AND -> 0
      [[], 0], // OR -> 0
      [[matchedJob], 1], // Fuzzy -> 1
    ]);
    const jobRepo = { createQueryBuilder: jest.fn(makeQb) } as unknown as Repository<Job>;
    const provider = new PostgresJobSearchProvider(
      searchTextService,
      documentClientService as unknown as DocumentClientService,
      jobRepo,
    );

    const res = await provider.searchPublicJobs(makeQuery({ q: 'Reacjs Seniorr' }));

    expect(getCallCount()).toBe(3);
    expect(res.data).toHaveLength(1);
    expect(res.data[0].id).toBe('job-fuzzy');

    const ftsParams = calls.andWhere
      .filter(([sql]) => typeof sql === 'string' && sql.includes('to_tsquery'))
      .map(([, params]) => params?.searchQuery);
    expect(ftsParams).toEqual(['reacjs:* & seniorr:*', 'reacjs:* | seniorr:*']);

    const fuzzyCall = calls.andWhere.find(([, params]) => params?.fuzzyQuery === 'reacjs seniorr');
    expect(fuzzyCall).toBeDefined();
  });

  it('matches skills with PostgreSQL word boundaries instead of substring ILIKE', async () => {
    const { makeQb, calls } = createMockQueryBuilder([[[buildJob()], 1]]);
    const jobRepo = { createQueryBuilder: jest.fn(makeQb) } as unknown as Repository<Job>;
    const provider = new PostgresJobSearchProvider(
      searchTextService,
      documentClientService as unknown as DocumentClientService,
      jobRepo,
    );

    await provider.searchPublicJobs(makeQuery({ skills: 'Java, Go, C++' }));

    expect(calls.setParameters).toContainEqual({
      skill0: '\\mjava\\M',
      skill1: '\\mgo\\M',
      skill2: '\\mcpp\\M',
    });
  });

  it('converts salaryMin/salaryMax using currency rate to VND and applies currency-normalized sorting', async () => {
    const { makeQb, calls } = createMockQueryBuilder([[[buildJob()], 1]]);
    const jobRepo = { createQueryBuilder: jest.fn(makeQb) } as unknown as Repository<Job>;
    const provider = new PostgresJobSearchProvider(
      searchTextService,
      documentClientService as unknown as DocumentClientService,
      jobRepo,
    );

    await provider.searchPublicJobs(
      makeQuery({
        salaryMin: 1000,
        salaryMax: 3000,
        salaryCurrency: 'USD',
        sort: JobSearchSort.SALARY_DESC,
      }),
    );

    const minCall = calls.andWhere.find(
      ([sql]) => typeof sql === 'string' && sql.includes(':salaryMinVnd'),
    );
    const maxCall = calls.andWhere.find(
      ([sql]) => typeof sql === 'string' && sql.includes(':salaryMaxVnd'),
    );
    expect(minCall?.[1]).toEqual({ salaryMinVnd: 25000000 });
    expect(maxCall?.[1]).toEqual({ salaryMaxVnd: 75000000 });
    expect(calls.orderBy[0][0]).toContain("WHEN 'USD' THEN 25000");
  });

  it('deduplicates companyLogoDocumentId calls across jobs on the same page', async () => {
    const jobs = [
      buildJob({ id: 'job-1', companyLogoDocumentId: 'doc-shared' }),
      buildJob({ id: 'job-2', companyLogoDocumentId: 'doc-shared' }),
      buildJob({ id: 'job-3', companyLogoDocumentId: 'doc-other' }),
      buildJob({
        id: 'job-4',
        companyLogoDocumentId: null,
        companyLogoUrl: 'https://static/a.png',
      }),
    ];
    const { makeQb } = createMockQueryBuilder([[jobs, 4]]);
    const jobRepo = { createQueryBuilder: jest.fn(makeQb) } as unknown as Repository<Job>;
    const provider = new PostgresJobSearchProvider(
      searchTextService,
      documentClientService as unknown as DocumentClientService,
      jobRepo,
    );

    const res = await provider.searchPublicJobs(makeQuery());

    expect(documentClientService.createDownloadUrl).toHaveBeenCalledTimes(2);
    expect(res.data[0].companyLogoUrl).toBe('https://cdn.example/doc-shared.png');
    expect(res.data[1].companyLogoUrl).toBe('https://cdn.example/doc-shared.png');
    expect(res.data[2].companyLogoUrl).toBe('https://cdn.example/doc-other.png');
    expect(res.data[3].companyLogoUrl).toBe('https://static/a.png');
  });

  it('expands location aliases when filtering by city name', async () => {
    const { makeQb, calls } = createMockQueryBuilder([[[buildJob()], 1]]);
    const jobRepo = { createQueryBuilder: jest.fn(makeQb) } as unknown as Repository<Job>;
    const provider = new PostgresJobSearchProvider(
      searchTextService,
      documentClientService as unknown as DocumentClientService,
      jobRepo,
    );

    await provider.searchPublicJobs(makeQuery({ location: 'Hồ Chí Minh' }));

    expect(calls.setParameters).toContainEqual({
      location0: '%ho chi minh%',
      location1: '%hcm%',
      location2: '%tphcm%',
      location3: '%tp hcm%',
      location4: '%sai gon%',
      location5: '%saigon%',
    });
  });
});
