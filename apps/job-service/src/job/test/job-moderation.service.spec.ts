import {
  JobExperienceLevel,
  JobModerationDecision,
  JobType,
  JobWorkingType,
} from '@nexhire/shared';
import { CompanyTrustLevel } from '../entities/job.enum';
import {
  DEFAULT_JOB_MODERATION_POLICY_RULES,
  JobModerationInput,
  JobModerationService,
} from '../moderation/job-moderation.service';

describe('JobModerationService', () => {
  let service: JobModerationService;

  beforeEach(() => {
    service = new JobModerationService();
  });

  it('classifies safe content as pending review for manual admin approval', async () => {
    const result = await service.moderate(
      {
        title: 'Backend Developer',
        description:
          'Develop and maintain REST APIs for a recruitment platform using NestJS, PostgreSQL, and RabbitMQ with a collaborative engineering team.',
        requirements:
          'At least one year of experience with Node.js, TypeScript, PostgreSQL, Git, and REST API development.',
        skills: ['NestJS', 'PostgreSQL', 'RabbitMQ'],
        benefits: 'Hybrid work, insurance, learning budget, and annual performance review.',
        salaryMin: 15_000_000,
        salaryMax: 25_000_000,
        experienceLevel: JobExperienceLevel.JUNIOR,
        workingType: JobWorkingType.HYBRID,
        employmentType: JobType.FULL_TIME,
        location: 'Ha Noi, Viet Nam',
      },
      { companyTrustLevel: CompanyTrustLevel.MEDIUM },
    );

    expect(result.decision).toBe(JobModerationDecision.PENDING_REVIEW);
    expect(result.riskScore).toBe(0);
    expect(result.matchedRules).toEqual([]);
  });

  it('classifies suspicious remote income content as needs review', async () => {
    const result = await service.moderate(
      {
        title: 'Remote Sales Collaborator',
        description:
          'Support customer outreach and weekly reporting. Lien he telegram de trao doi them ve lich lam viec.',
        requirements: 'Can giao tiep tot.',
        skills: ['Sales'],
        salaryMin: 10_000_000,
        salaryMax: 15_000_000,
        experienceLevel: JobExperienceLevel.FRESHER,
        workingType: JobWorkingType.REMOTE,
        employmentType: JobType.PART_TIME,
        location: 'Remote',
      },
      { companyTrustLevel: CompanyTrustLevel.MEDIUM },
    );

    expect(result.decision).toBe(JobModerationDecision.NEEDS_REVIEW);
    expect(result.riskScore).toBeGreaterThanOrEqual(50);
    expect(result.matchedRules).toContain('RISK_KEYWORD_TELEGRAM_CONTACT');
    expect(result.matchedRules).toContain('LOW_DESCRIPTION_LENGTH');
  });

  it('classifies upfront payment scam signals as should reject', async () => {
    const result = await service.moderate(
      {
        title: 'Cong tac vien online',
        description:
          'Ung vien can dong phi ho so va chuyen khoan truoc de nhan viec. Vui long nap tien theo huong dan.',
        requirements: 'Co dien thoai va tai khoan ngan hang.',
        skills: ['Online sales'],
        salaryMin: 10_000_000,
        salaryMax: 50_000_000,
        experienceLevel: JobExperienceLevel.INTERN,
        workingType: JobWorkingType.REMOTE,
        employmentType: JobType.PART_TIME,
        location: 'Remote',
      },
      { companyTrustLevel: CompanyTrustLevel.MEDIUM },
    );

    expect(result.decision).toBe(JobModerationDecision.SHOULD_REJECT);
    expect(result.riskScore).toBe(100);
    expect(result.matchedRules).toContain('RISK_KEYWORD_APPLICATION_FEE');
    expect(result.matchedRules).toContain('REMOTE_JOB_WITH_UPFRONT_PAYMENT');
  });

  it('adds risk for low-trust companies without auto-rejecting safe content', async () => {
    const result = await service.moderate(
      {
        title: 'Backend Developer',
        description:
          'Develop and maintain REST APIs for a recruitment platform using NestJS, PostgreSQL, and RabbitMQ with a collaborative engineering team.',
        requirements:
          'At least one year of experience with Node.js, TypeScript, PostgreSQL, Git, and REST API development.',
        skills: ['NestJS', 'PostgreSQL', 'RabbitMQ'],
        benefits: 'Hybrid work, insurance, learning budget, and annual performance review.',
        salaryMin: 15_000_000,
        salaryMax: 25_000_000,
        experienceLevel: JobExperienceLevel.JUNIOR,
        workingType: JobWorkingType.HYBRID,
        employmentType: JobType.FULL_TIME,
        location: 'Ha Noi, Viet Nam',
      },
      { companyTrustLevel: CompanyTrustLevel.LOW },
    );

    expect(result.decision).toBe(JobModerationDecision.PENDING_REVIEW);
    expect(result.riskScore).toBe(20);
    expect(result.matchedRules).toContain('LOW_COMPANY_TRUST_LEVEL');
  });

  it('uses the active policy snapshot when one exists', async () => {
    service = new JobModerationService({
      findOne: jest.fn().mockResolvedValue({
        id: '00000000-0000-0000-0000-000000000001',
        version: 3,
        rules: {
          ...DEFAULT_JOB_MODERATION_POLICY_RULES,
          keywordRules: [
            {
              id: 'CUSTOM_POLICY_KEYWORD',
              keyword: 'manual review phrase',
              score: 30,
              reason: 'Custom policy keyword matched',
              enabled: true,
            },
          ],
        },
      }),
    } as any);

    const result = await service.moderate(
      {
        title: 'Backend Developer',
        description:
          'This job includes a manual review phrase while still providing enough legitimate detail for candidates.',
        requirements:
          'At least one year of experience with Node.js, TypeScript, PostgreSQL, Git, and REST API development.',
        skills: ['NestJS'],
        salaryMin: 15_000_000,
        salaryMax: 25_000_000,
        experienceLevel: JobExperienceLevel.JUNIOR,
        workingType: JobWorkingType.HYBRID,
        employmentType: JobType.FULL_TIME,
        location: 'Ha Noi, Viet Nam',
      },
      { companyTrustLevel: CompanyTrustLevel.MEDIUM },
    );

    expect(result.policyId).toBe('00000000-0000-0000-0000-000000000001');
    expect(result.policyVersion).toBe(3);
    expect(result.matchedRules).toContain('CUSTOM_POLICY_KEYWORD');
  });

  const bilingualJob: JobModerationInput = {
    title: 'Backend Developer',
    description:
      'Develop and maintain recruitment platform APIs with a cross-functional engineering team. Document your work and improve reliability.',
    requirements:
      'At least one year of professional experience with Node.js, TypeScript and PostgreSQL.',
    skills: ['NestJS', 'PostgreSQL'],
    experienceLevel: JobExperienceLevel.JUNIOR,
    workingType: JobWorkingType.HYBRID,
    employmentType: JobType.FULL_TIME,
    location: 'Ha Noi, Viet Nam',
  };
  const company = { companyTrustLevel: CompanyTrustLevel.MEDIUM };

  it('scores a bilingual deposit request once even when multiple aliases match', async () => {
    const result = await service.moderate(
      {
        ...bilingualJob,
        requirements:
          'Ứng viên phải đặt cọc và nộp tiền bảo đảm. Candidates must pay a deposit. An upfront deposit is required.',
      },
      company,
    );

    expect(result.matchedRules).toEqual(['RISK_KEYWORD_DEPOSIT']);
    expect(result.riskScore).toBe(50);
  });

  it.each([
    'No application fee is required and upfront payment is not required.',
    'There is no application fee or upfront payment.',
    'There is no upfront deposit required. Training fees will not be charged.',
    'We don’t ask for an application fee. Candidates are not required to pay a deposit.',
    'Không yêu cầu đóng phí hồ sơ. Ứng viên không phải đặt cọc hay chuyển khoản trước.',
    'Không thu phí đào tạo. Phí đồng phục không bắt buộc.',
    'Không thu phí ứng tuyển hay tiền ký quỹ. Ứng viên không yêu cầu nộp tiền bảo đảm.',
    'Phí nộp đơn được miễn. Tiền ký quỹ không phải nộp.',
    'Ứng viên không phải nộp bất kỳ khoản tiền ký quỹ nào.',
  ])('does not score clear bilingual payment disclaimers in remote ads: %s', async (benefits) => {
    const result = await service.moderate(
      { ...bilingualJob, benefits, workingType: JobWorkingType.REMOTE },
      company,
    );

    expect(result.matchedRules).toEqual([]);
    expect(result.riskScore).toBe(0);
  });

  it('still identifies a genuine payment request alongside a disclaimer in a remote ad', async () => {
    const result = await service.moderate(
      {
        ...bilingualJob,
        benefits: 'No application fee is required, but candidates must pay a deposit.',
        workingType: JobWorkingType.REMOTE,
      },
      company,
    );

    expect(result.matchedRules).toEqual([
      'RISK_KEYWORD_DEPOSIT',
      'REMOTE_JOB_WITH_UPFRONT_PAYMENT',
    ]);
    expect(result.riskScore).toBe(100);
  });

  it('scores a real Vietnamese alias after an unrelated disclaimer in a remote ad', async () => {
    const result = await service.moderate(
      {
        ...bilingualJob,
        benefits: 'Không thu phí ứng tuyển, nhưng ứng viên phải nộp tiền bảo đảm.',
        workingType: JobWorkingType.REMOTE,
      },
      company,
    );

    expect(result.matchedRules).toEqual([
      'RISK_KEYWORD_DEPOSIT',
      'REMOTE_JOB_WITH_UPFRONT_PAYMENT',
    ]);
  });

  it('keeps no-interview claims and unusually high no-experience internship pay as risk signals', async () => {
    const result = await service.moderate(
      {
        ...bilingualJob,
        benefits: 'No interview is required. No experience required.',
        employmentType: JobType.INTERNSHIP,
        salaryMax: 21_000_000,
      },
      company,
    );

    expect(result.matchedRules).toEqual([
      'RISK_KEYWORD_NO_INTERVIEW',
      'INTERNSHIP_UNREALISTIC_NO_EXPERIENCE_SALARY',
    ]);
  });
});
