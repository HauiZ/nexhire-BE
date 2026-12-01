import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { JobStatus } from '@nexhire/shared';
import { Brackets, Repository, SelectQueryBuilder } from 'typeorm';
import { JobSearchSort, PublicJobQueryDto, RecruiterJobQueryDto } from '../dto/job-query.dto';
import { JobResponseDto, PublicJobListItemDto } from '../dto/job-response.dto';
import { Job } from '../entities/job.entity';
import { DocumentClientService } from '../../document-client/document-client.service';
import { JobSearchProvider, Paginated } from './job-search.types';
import { JobSearchTextService } from './job-search-text.service';

const SALARY_TO_VND_RATES: Readonly<Record<string, number>> = {
  VND: 1,
  USD: 25000,
  EUR: 27000,
  GBP: 32000,
  JPY: 170,
  SGD: 18500,
};

const SALARY_CURRENCY_RATE_SQL = `CASE UPPER(COALESCE(job.salaryCurrency, 'VND'))
  WHEN 'USD' THEN 25000
  WHEN 'EUR' THEN 27000
  WHEN 'GBP' THEN 32000
  WHEN 'JPY' THEN 170
  WHEN 'SGD' THEN 18500
  ELSE 1
END`;

const FUZZY_SIMILARITY_THRESHOLD = 0.25;
const FUZZY_WORD_SIMILARITY_THRESHOLD = 0.35;

type TextFilterOptions =
  | { mode: 'none' }
  | { mode: 'fts'; tsQuery: string }
  | { mode: 'fuzzy'; fuzzyQuery: string };

@Injectable()
export class PostgresJobSearchProvider implements JobSearchProvider {
  private readonly logger = new Logger(PostgresJobSearchProvider.name);

  constructor(
    private readonly searchTextService: JobSearchTextService,
    private readonly documentClientService: DocumentClientService,
    @InjectRepository(Job)
    private readonly jobRepo: Repository<Job>,
  ) {}

  async searchPublicJobs(query: PublicJobQueryDto): Promise<Paginated<PublicJobListItemDto>> {
    const [jobs, total] = await this.executeSearch(
      () =>
        this.jobRepo
          .createQueryBuilder('job')
          .where('job.status = :status', { status: JobStatus.PUBLISHED }),
      query,
    );
    const logoUrlMap = await this.resolveCompanyLogoUrls(jobs);
    return this.paginate(
      jobs.map((job) => this.mapPublicJob(job, logoUrlMap)),
      query.page,
      query.limit,
      total,
    );
  }

  async searchPublicCompanyJobs(
    companyId: string,
    query: PublicJobQueryDto,
  ): Promise<Paginated<PublicJobListItemDto>> {
    const [jobs, total] = await this.executeSearch(
      () =>
        this.jobRepo
          .createQueryBuilder('job')
          .where('job.status = :status', { status: JobStatus.PUBLISHED })
          .andWhere('job.companyId = :companyId', { companyId }),
      query,
    );
    const logoUrlMap = await this.resolveCompanyLogoUrls(jobs);
    return this.paginate(
      jobs.map((job) => this.mapPublicJob(job, logoUrlMap)),
      query.page,
      query.limit,
      total,
    );
  }

  async searchCompanyJobs(
    companyId: string,
    query: RecruiterJobQueryDto,
  ): Promise<Paginated<JobResponseDto>> {
    const [jobs, total] = await this.executeSearch(() => {
      const qb = this.jobRepo
        .createQueryBuilder('job')
        .where('job.companyId = :companyId', { companyId });
      if (query.status) {
        qb.andWhere('job.status = :status', { status: query.status });
      }
      return qb;
    }, query);
    const logoUrlMap = await this.resolveCompanyLogoUrls(jobs);
    return this.paginate(
      jobs.map((job) => this.mapCompanyJob(job, logoUrlMap)),
      query.page,
      query.limit,
      total,
    );
  }

  private async executeSearch(
    buildBaseQuery: () => SelectQueryBuilder<Job>,
    query: PublicJobQueryDto | RecruiterJobQueryDto,
  ): Promise<[Job[], number]> {
    const rawQuery = (query.q ?? query.search ?? '').trim();
    if (!rawQuery) {
      return this.runQuery(buildBaseQuery, query, { mode: 'none' });
    }

    const normalizedRaw = this.searchTextService.normalize(rawQuery);
    if (!normalizedRaw) {
      return [[], 0];
    }

    const expressions = this.searchTextService.extractTsExpressions(rawQuery);
    if (expressions.length === 0) {
      return this.runQuery(buildBaseQuery, query, { mode: 'none' });
    }

    const andTsQuery = expressions.join(' & ');
    const [andJobs, andTotal] = await this.runQuery(buildBaseQuery, query, {
      mode: 'fts',
      tsQuery: andTsQuery,
    });
    if (andTotal > 0) {
      return [andJobs, andTotal];
    }

    if (expressions.length > 1) {
      const orTsQuery = expressions.join(' | ');
      const [orJobs, orTotal] = await this.runQuery(buildBaseQuery, query, {
        mode: 'fts',
        tsQuery: orTsQuery,
      });
      if (orTotal > 0) {
        return [orJobs, orTotal];
      }
    }

    const fuzzyQuery = this.searchTextService.buildFuzzyQuery(rawQuery);
    if (fuzzyQuery.length >= 2) {
      try {
        return await this.runQuery(buildBaseQuery, query, {
          mode: 'fuzzy',
          fuzzyQuery,
        });
      } catch (error) {
        this.logger.warn(
          `Fuzzy search fallback skipped (ensure pg_trgm migration is applied): ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }

    return [[], 0];
  }

  private runQuery(
    buildBaseQuery: () => SelectQueryBuilder<Job>,
    query: PublicJobQueryDto | RecruiterJobQueryDto,
    textFilter: TextFilterOptions,
  ): Promise<[Job[], number]> {
    const qb = buildBaseQuery().skip(query.skip).take(query.limit);
    this.applyPublicFilters(qb, query, textFilter);
    this.applyJobSort(qb, query, textFilter);
    return qb.getManyAndCount();
  }

  private applyPublicFilters(
    qb: SelectQueryBuilder<Job>,
    query: PublicJobQueryDto | RecruiterJobQueryDto,
    textFilter: TextFilterOptions,
  ): void {
    if (textFilter.mode === 'fts') {
      qb.andWhere('job.search_vector @@ to_tsquery(:searchConfig, :searchQuery)', {
        searchConfig: 'simple',
        searchQuery: textFilter.tsQuery,
      }).addSelect(
        'ts_rank_cd(job.search_vector, to_tsquery(:searchConfig, :searchQuery))',
        'search_rank',
      );
    } else if (textFilter.mode === 'fuzzy') {
      qb.andWhere(
        new Brackets((where) => {
          where
            .where('similarity(job.searchTitle, :fuzzyQuery) >= :fuzzySimThreshold')
            .orWhere('similarity(job.searchSkills, :fuzzyQuery) >= :fuzzySimThreshold')
            .orWhere('similarity(job.searchCompanyName, :fuzzyQuery) >= :fuzzySimThreshold')
            .orWhere('similarity(job.searchLocation, :fuzzyQuery) >= :fuzzySimThreshold')
            .orWhere('word_similarity(:fuzzyQuery, job.searchTitle) >= :fuzzyWordThreshold')
            .orWhere('word_similarity(:fuzzyQuery, job.searchSkills) >= :fuzzyWordThreshold')
            .orWhere('word_similarity(:fuzzyQuery, job.searchCompanyName) >= :fuzzyWordThreshold')
            .orWhere('word_similarity(:fuzzyQuery, job.searchLocation) >= :fuzzyWordThreshold');
        }),
        {
          fuzzyQuery: textFilter.fuzzyQuery,
          fuzzySimThreshold: FUZZY_SIMILARITY_THRESHOLD,
          fuzzyWordThreshold: FUZZY_WORD_SIMILARITY_THRESHOLD,
        },
      ).addSelect(
        `GREATEST(
          word_similarity(:fuzzyQuery, job.searchTitle),
          word_similarity(:fuzzyQuery, job.searchSkills),
          word_similarity(:fuzzyQuery, job.searchCompanyName),
          word_similarity(:fuzzyQuery, job.searchLocation),
          similarity(job.searchTitle, :fuzzyQuery),
          similarity(job.searchSkills, :fuzzyQuery),
          similarity(job.searchCompanyName, :fuzzyQuery),
          similarity(job.searchLocation, :fuzzyQuery)
        )`,
        'search_rank',
      );
    }

    const skillTerms = this.parseSkillQuery(query.skills);
    if (skillTerms.length > 0) {
      const skillParams: Record<string, string> = Object.fromEntries(
        skillTerms.map((skill, index) => [
          `skill${index}`,
          `\\m${this.searchTextService.escapeRegex(skill)}\\M`,
        ]),
      );
      qb.andWhere(
        new Brackets((where) => {
          for (const [index] of skillTerms.entries()) {
            const condition = `job.searchSkills ~ :skill${index}`;
            if (index === 0) {
              where.where(condition);
            } else {
              where.orWhere(condition);
            }
          }
        }),
      )
        .addSelect(
          `(${skillTerms
            .map((_, index) => `CASE WHEN job.searchSkills ~ :skill${index} THEN 1 ELSE 0 END`)
            .join(' + ')})`,
          'skill_match_count',
        )
        .setParameters(skillParams);
    }
    if (query.location) {
      const locationTerms = this.searchTextService.expandLocationTerms(query.location);
      if (locationTerms.length > 0) {
        const locationParams: Record<string, string> = Object.fromEntries(
          locationTerms.map((term, index) => [`location${index}`, `%${term}%`]),
        );
        qb.andWhere(
          new Brackets((where) => {
            for (const [index] of locationTerms.entries()) {
              const condition = `job.searchLocation ILIKE :location${index}`;
              if (index === 0) {
                where.where(condition);
              } else {
                where.orWhere(condition);
              }
            }
          }),
        ).setParameters(locationParams);
      }
    }
    if (query.employmentType) {
      qb.andWhere('job.employmentType = :employmentType', { employmentType: query.employmentType });
    }
    if (query.workingType) {
      qb.andWhere('job.workingType = :workingType', { workingType: query.workingType });
    }
    if (query.experienceLevel) {
      qb.andWhere('job.experienceLevel = :experienceLevel', {
        experienceLevel: query.experienceLevel,
      });
    }
    if (query.categoryId) {
      qb.andWhere('job.categoryId = :categoryId', { categoryId: query.categoryId });
    }

    const queryCurrencyRate = this.resolveCurrencyRate(query.salaryCurrency);
    if (query.salaryMin !== undefined) {
      qb.andWhere('job.isSalaryVisible = true').andWhere(
        `CAST(job.salaryMax AS BIGINT) * (${SALARY_CURRENCY_RATE_SQL}) >= :salaryMinVnd`,
        {
          salaryMinVnd: Math.round(query.salaryMin * queryCurrencyRate),
        },
      );
    }
    if (query.salaryMax !== undefined) {
      qb.andWhere('job.isSalaryVisible = true').andWhere(
        `CAST(job.salaryMin AS BIGINT) * (${SALARY_CURRENCY_RATE_SQL}) <= :salaryMaxVnd`,
        {
          salaryMaxVnd: Math.round(query.salaryMax * queryCurrencyRate),
        },
      );
    }
  }

  private applyJobSort(
    qb: SelectQueryBuilder<Job>,
    query: PublicJobQueryDto | RecruiterJobQueryDto,
    textFilter: TextFilterOptions,
  ): void {
    const hasTextRank = textFilter.mode !== 'none';
    const sort = query.sort ?? (hasTextRank ? JobSearchSort.RELEVANCE : JobSearchSort.LATEST);
    const hasSkillFilter = this.parseSkillQuery(query.skills).length > 0;
    const orderBySkillMatch = (): boolean => {
      if (!hasSkillFilter) {
        return false;
      }
      qb.orderBy('skill_match_count', 'DESC');
      return true;
    };
    const addOrSetOrder = (
      expression: string,
      direction: 'ASC' | 'DESC',
      nulls?: 'NULLS FIRST' | 'NULLS LAST',
    ) => {
      if (hasSkillFilter) {
        qb.addOrderBy(expression, direction, nulls);
      } else {
        qb.orderBy(expression, direction, nulls);
      }
    };

    if (sort === JobSearchSort.RELEVANCE && hasTextRank) {
      orderBySkillMatch();
      addOrSetOrder('search_rank', 'DESC');
      qb.addOrderBy('job.publishedAt', 'DESC');
      return;
    }
    if (sort === JobSearchSort.DEADLINE_ASC) {
      orderBySkillMatch();
      addOrSetOrder('job.deadline', 'ASC', 'NULLS LAST');
      qb.addOrderBy('job.publishedAt', 'DESC');
      return;
    }
    if (sort === JobSearchSort.SALARY_DESC) {
      orderBySkillMatch();
      addOrSetOrder(
        `CASE WHEN job.isSalaryVisible = true AND job.salaryMax IS NOT NULL THEN CAST(job.salaryMax AS BIGINT) * (${SALARY_CURRENCY_RATE_SQL}) ELSE NULL END`,
        'DESC',
        'NULLS LAST',
      );
      qb.addOrderBy('job.publishedAt', 'DESC');
      return;
    }
    if (sort === JobSearchSort.SALARY_ASC) {
      orderBySkillMatch();
      addOrSetOrder(
        `CASE WHEN job.isSalaryVisible = true AND job.salaryMin IS NOT NULL THEN CAST(job.salaryMin AS BIGINT) * (${SALARY_CURRENCY_RATE_SQL}) ELSE NULL END`,
        'ASC',
        'NULLS LAST',
      );
      qb.addOrderBy('job.publishedAt', 'DESC');
      return;
    }
    orderBySkillMatch();
    addOrSetOrder('job.publishedAt', 'DESC');
    qb.addOrderBy('job.createdAt', 'DESC');
  }

  private resolveCurrencyRate(currency: string | undefined): number {
    if (!currency) {
      return 1;
    }
    return SALARY_TO_VND_RATES[currency.trim().toUpperCase()] ?? 1;
  }

  private parseSkillQuery(value: string | undefined): string[] {
    return this.searchTextService.parseSkillQuery(value);
  }

  private paginate<T>(data: T[], page: number, limit: number, total: number): Paginated<T> {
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

  private mapPublicJob(
    job: Job,
    logoUrlMap: ReadonlyMap<string, string | null>,
  ): PublicJobListItemDto {
    return {
      id: job.id,
      title: job.title,
      companyId: job.companyId,
      companyName: job.companyName,
      companyLogoUrl: this.getResolvedLogoUrl(job, logoUrlMap),
      companyLogoDocumentId: job.companyLogoDocumentId,
      skills: job.skills,
      categoryId: job.categoryId,
      employmentType: job.employmentType,
      workingType: job.workingType,
      experienceLevel: job.experienceLevel,
      location: job.location,
      salaryMin: job.isSalaryVisible ? job.salaryMin : null,
      salaryMax: job.isSalaryVisible ? job.salaryMax : null,
      salaryCurrency: job.salaryCurrency,
      isSalaryVisible: job.isSalaryVisible,
      deadline: job.deadline,
      publishedAt: job.publishedAt,
    };
  }

  private mapCompanyJob(job: Job, logoUrlMap: ReadonlyMap<string, string | null>): JobResponseDto {
    return {
      id: job.id,
      companyId: job.companyId,
      companyName: job.companyName,
      companyLogoUrl: this.getResolvedLogoUrl(job, logoUrlMap),
      companyLogoDocumentId: job.companyLogoDocumentId,
      title: job.title,
      description: job.description,
      requirements: job.requirements,
      skills: job.skills,
      benefits: job.benefits,
      categoryId: job.categoryId,
      employmentType: job.employmentType,
      workingType: job.workingType,
      experienceLevel: job.experienceLevel,
      location: job.location,
      salaryMin: job.isSalaryVisible ? job.salaryMin : null,
      salaryMax: job.isSalaryVisible ? job.salaryMax : null,
      salaryCurrency: job.salaryCurrency,
      isSalaryVisible: job.isSalaryVisible,
      deadline: job.deadline,
      numberOfOpenings: job.numberOfOpenings,
      status: job.status,
      version: job.version,
      applicationCount: job.applicationCount,
      publishedAt: job.publishedAt,
      closedAt: job.closedAt,
      reviewedAt: job.reviewedAt,
      reviewReason: job.reviewReason,
      unpublishedAt: job.unpublishedAt,
      unpublishReason: job.unpublishReason,
      moderation: {
        riskScore: job.riskScore,
        riskLevel: job.riskLevel,
        decision: job.moderationDecision,
        reasons: job.moderationReasons,
        matchedRules: job.moderationMatchedRules,
        policyId: job.moderationPolicyId,
        policyVersion: job.moderationPolicyVersion,
      },
      createdAt: job.createdAt,
      updatedAt: job.updatedAt,
    };
  }

  private getResolvedLogoUrl(
    job: Job,
    logoUrlMap: ReadonlyMap<string, string | null>,
  ): string | null {
    if (!job.companyLogoDocumentId) {
      return job.companyLogoUrl;
    }
    return logoUrlMap.get(job.companyLogoDocumentId) ?? job.companyLogoUrl;
  }

  private async resolveCompanyLogoUrls(jobs: Job[]): Promise<Map<string, string | null>> {
    const uniqueDocIds = Array.from(
      new Set(
        jobs
          .map((job) => job.companyLogoDocumentId)
          .filter((docId): docId is string => Boolean(docId)),
      ),
    );
    const resolved = new Map<string, string | null>();
    if (uniqueDocIds.length === 0) {
      return resolved;
    }

    await Promise.all(
      uniqueDocIds.map(async (docId) => {
        try {
          const download = await this.documentClientService.createDownloadUrl(docId);
          resolved.set(docId, download.url);
        } catch {
          resolved.set(docId, null);
        }
      }),
    );

    return resolved;
  }
}
