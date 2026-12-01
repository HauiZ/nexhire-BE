import { Injectable } from '@nestjs/common';
import { UpdateJobDto } from '../dto/job-input.dto';
import { JobRevision } from '../entities/job-revision.entity';

export type TsQueryMode = 'and' | 'or';

const TECH_TOKEN_REPLACEMENTS: ReadonlyArray<[RegExp, string]> = [
  [/(^|[\s,;/|()[\]])c\+\+(?=$|[\s,;/|()[\].!?])/g, '$1cpp'],
  [/(^|[\s,;/|()[\]])c#(?=$|[\s,;/|()[\].!?])/g, '$1csharp'],
  [/(^|[\s,;/|()[\]])f#(?=$|[\s,;/|()[\].!?])/g, '$1fsharp'],
  [/(^|[\s,;/|()[\]])asp\.net(?=$|[\s,;/|()[\].!?])/g, '$1aspnet dotnet'],
  [/(^|[\s,;/|()[\]])\.net(?=$|[\s,;/|()[\].!?])/g, '$1dotnet'],
  [/(^|[\s,;/|()[\]])node\.js(?=$|[\s,;/|()[\].!?])/g, '$1nodejs'],
  [/(^|[\s,;/|()[\]])next\.js(?=$|[\s,;/|()[\].!?])/g, '$1nextjs'],
  [/(^|[\s,;/|()[\]])nuxt\.js(?=$|[\s,;/|()[\].!?])/g, '$1nuxtjs'],
  [/(^|[\s,;/|()[\]])vue\.js(?=$|[\s,;/|()[\].!?])/g, '$1vuejs'],
  [/(^|[\s,;/|()[\]])react\.js(?=$|[\s,;/|()[\].!?])/g, '$1reactjs'],
  [/(^|[\s,;/|()[\]])nest\.js(?=$|[\s,;/|()[\].!?])/g, '$1nestjs'],
  [/(^|[\s,;/|()[\]])express\.js(?=$|[\s,;/|()[\].!?])/g, '$1expressjs'],
  [/(^|[\s,;/|()[\]])three\.js(?=$|[\s,;/|()[\].!?])/g, '$1threejs'],
  [/(^|[\s,;/|()[\]])objective-c(?=$|[\s,;/|()[\].!?])/g, '$1objectivec'],
  [/(^|[\s,;/|()[\]])ui\/ux(?=$|[\s,;/|()[\].!?])/g, '$1uiux'],
  [/(^|[\s,;/|()[\]])ci\/cd(?=$|[\s,;/|()[\].!?])/g, '$1cicd'],
];

const SYNONYM_GROUPS: ReadonlyArray<ReadonlyArray<string>> = [
  ['fe', 'frontend'],
  ['be', 'backend'],
  ['js', 'javascript'],
  ['ts', 'typescript'],
  ['py', 'python'],
  ['k8s', 'kubernetes'],
  ['pg', 'postgres', 'postgresql'],
  ['mongo', 'mongodb'],
  ['go', 'golang'],
  ['react', 'reactjs'],
  ['node', 'nodejs'],
  ['next', 'nextjs'],
  ['vue', 'vuejs'],
  ['nest', 'nestjs'],
  ['express', 'expressjs'],
  ['qa', 'tester', 'testing'],
  ['dev', 'developer'],
  ['intern', 'internship'],
  ['hr', 'recruiter'],
  ['sale', 'sales'],
  ['accountant', 'accounting'],
  ['design', 'designer'],
];

interface BilingualPhraseGroup {
  phrases: ReadonlyArray<string>;
  tsExpression: string;
}

const BILINGUAL_PHRASE_GROUPS: ReadonlyArray<BilingualPhraseGroup> = [
  {
    phrases: ['lap trinh vien', 'lap trinh'],
    tsExpression: '((lap:* & trinh:*) | dev:* | developer:*)',
  },
  {
    phrases: ['nhan su'],
    tsExpression: '((nhan:* & su:*) | hr:* | recruiter:*)',
  },
  {
    phrases: ['ke toan'],
    tsExpression: '((ke:* & toan:*) | accountant:* | accounting:*)',
  },
  {
    phrases: ['kinh doanh', 'ban hang'],
    tsExpression: '((kinh:* & doanh:*) | (ban:* & hang:*) | sale:* | sales:*)',
  },
  {
    phrases: ['thiet ke'],
    tsExpression: '((thiet:* & ke:*) | design:* | designer:*)',
  },
  {
    phrases: ['thuc tap sinh', 'thuc tap'],
    tsExpression: '((thuc:* & tap:*) | intern:* | internship:*)',
  },
  {
    phrases: ['kiem thu'],
    tsExpression: '((kiem:* & thu:*) | qa:* | tester:* | testing:*)',
  },
  {
    phrases: ['ho chi minh', 'tp hcm', 'tphcm', 'sai gon', 'saigon', 'hcm'],
    tsExpression: '((ho:* & chi:* & minh:*) | hcm:* | tphcm:* | (sai:* & gon:*) | saigon:*)',
  },
  {
    phrases: ['ha noi', 'hanoi', 'hn'],
    tsExpression: '((ha:* & noi:*) | hanoi:* | hn:*)',
  },
  {
    phrases: ['da nang', 'danang'],
    tsExpression: '((da:* & nang:*) | danang:*)',
  },
];

const LOCATION_ALIAS_GROUPS: ReadonlyArray<ReadonlyArray<string>> = [
  ['ho chi minh', 'hcm', 'tphcm', 'tp hcm', 'sai gon', 'saigon'],
  ['ha noi', 'hanoi', 'hn'],
  ['da nang', 'danang'],
];

const SYNONYM_MAP: ReadonlyMap<string, ReadonlyArray<string>> = (() => {
  const map = new Map<string, ReadonlyArray<string>>();
  for (const group of SYNONYM_GROUPS) {
    for (const term of group) {
      map.set(term, group);
    }
  }
  return map;
})();

const WORD_TO_BILINGUAL_EXPR: ReadonlyMap<string, string> = new Map([
  ['dev', '((lap:* & trinh:*) | dev:* | developer:*)'],
  ['developer', '((lap:* & trinh:*) | dev:* | developer:*)'],
  ['hr', '((nhan:* & su:*) | hr:* | recruiter:*)'],
  ['accountant', '((ke:* & toan:*) | accountant:* | accounting:*)'],
  ['accounting', '((ke:* & toan:*) | accountant:* | accounting:*)'],
  ['sale', '((kinh:* & doanh:*) | (ban:* & hang:*) | sale:* | sales:*)'],
  ['sales', '((kinh:* & doanh:*) | (ban:* & hang:*) | sale:* | sales:*)'],
  ['design', '((thiet:* & ke:*) | design:* | designer:*)'],
  ['designer', '((thiet:* & ke:*) | design:* | designer:*)'],
  ['intern', '((thuc:* & tap:*) | intern:* | internship:*)'],
  ['internship', '((thuc:* & tap:*) | intern:* | internship:*)'],
  ['qa', '((kiem:* & thu:*) | qa:* | tester:* | testing:*)'],
  ['tester', '((kiem:* & thu:*) | qa:* | tester:* | testing:*)'],
  ['hcm', '((ho:* & chi:* & minh:*) | hcm:* | tphcm:* | (sai:* & gon:*) | saigon:*)'],
  ['tphcm', '((ho:* & chi:* & minh:*) | hcm:* | tphcm:* | (sai:* & gon:*) | saigon:*)'],
  ['saigon', '((ho:* & chi:* & minh:*) | hcm:* | tphcm:* | (sai:* & gon:*) | saigon:*)'],
  ['hanoi', '((ha:* & noi:*) | hanoi:* | hn:*)'],
  ['hn', '((ha:* & noi:*) | hanoi:* | hn:*)'],
  ['danang', '((da:* & nang:*) | danang:*)'],
]);

@Injectable()
export class JobSearchTextService {
  private readonly genericQueryTerms = new Set([
    // Vietnamese filler/stop words
    'cac',
    'can',
    'cho',
    'co',
    'cong',
    'cua',
    'dung',
    'khong',
    'ky',
    'la',
    'lam',
    'mot',
    'muon',
    'nang',
    'nghe',
    'nhung',
    'tai',
    'tim',
    'tuyen',
    'va',
    'viec',
    'voi',
    // English filler/stop words
    'and',
    'at',
    'for',
    'from',
    'hiring',
    'in',
    'job',
    'jobs',
    'looking',
    'needed',
    'of',
    'on',
    'opening',
    'position',
    'role',
    'the',
    'to',
    'with',
  ]);

  buildSearchFields(
    job: Partial<
      Pick<
        UpdateJobDto | JobRevision,
        'title' | 'description' | 'requirements' | 'skills' | 'location'
      >
    >,
    companyName: string | null,
  ) {
    const searchTitle = this.normalize(job.title ?? '');
    const searchDescription = this.normalize(job.description ?? '');
    const searchRequirements = this.normalize(job.requirements ?? '');
    const searchSkills = this.normalize(this.normalizeSkills(job.skills).join(' '));
    const searchCompanyName = this.normalize(companyName ?? '');
    const searchLocation = this.normalize(job.location ?? '');
    return {
      searchTitle,
      searchDescription,
      searchRequirements,
      searchSkills,
      searchCompanyName,
      searchLocation,
      searchText: [
        searchTitle,
        searchDescription,
        searchRequirements,
        searchSkills,
        searchCompanyName,
        searchLocation,
      ]
        .filter(Boolean)
        .join(' '),
    };
  }

  normalizeSkills(skills: string[] | undefined | null): string[] {
    if (!skills || !Array.isArray(skills)) {
      return [];
    }
    return Array.from(
      new Set(skills.map((skill) => skill?.trim()).filter((skill) => skill && skill.length > 0)),
    );
  }

  parseSkillQuery(value: string | undefined): string[] {
    if (!value) {
      return [];
    }
    return value
      .split(',')
      .map((skill) => this.normalize(skill))
      .filter(Boolean);
  }

  buildTsQuery(value: string, mode: TsQueryMode = 'and'): string {
    const expressions = this.extractTsExpressions(value);
    if (expressions.length === 0) {
      return '';
    }
    const operator = mode === 'or' ? ' | ' : ' & ';
    return expressions.join(operator);
  }

  extractTsExpressions(value: string): string[] {
    let remaining = this.normalize(value);
    if (!remaining) {
      return [];
    }

    const expressions = new Set<string>();

    for (const group of BILINGUAL_PHRASE_GROUPS) {
      for (const phrase of group.phrases) {
        if (!phrase.includes(' ')) {
          continue;
        }
        const pattern = new RegExp(`(^|\\s)${this.escapeRegex(phrase)}(?=$|\\s)`, 'g');
        if (pattern.test(remaining)) {
          expressions.add(group.tsExpression);
          remaining = remaining.replace(pattern, ' ').replace(/\s+/g, ' ').trim();
        }
      }
    }

    const terms = this.extractSearchTerms(remaining);
    for (const term of terms) {
      const bilingualExpr = WORD_TO_BILINGUAL_EXPR.get(term);
      if (bilingualExpr) {
        expressions.add(bilingualExpr);
        continue;
      }
      const synonyms = SYNONYM_MAP.get(term);
      if (synonyms && synonyms.length > 1) {
        const expanded = synonyms.map((syn) => `${syn.replace(/'/g, "''")}:*`).join(' | ');
        expressions.add(`(${expanded})`);
        continue;
      }
      expressions.add(`${term.replace(/'/g, "''")}:*`);
    }

    return Array.from(expressions);
  }

  expandLocationTerms(location: string): string[] {
    const normalized = this.normalize(location)
      .replace(/^(thanh pho|tp|tinh)\s+/i, '')
      .trim();
    if (!normalized) {
      return [];
    }
    for (const group of LOCATION_ALIAS_GROUPS) {
      if (group.some((alias) => normalized === alias || normalized.includes(alias))) {
        return [...group];
      }
    }
    return [normalized];
  }

  buildFuzzyQuery(value: string): string {
    return this.extractSearchTerms(value).join(' ');
  }

  escapeRegex(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  extractSearchTerms(value: string): string[] {
    return Array.from(
      new Set(
        this.normalize(value)
          .split(' ')
          .map((term) => term.trim())
          .map((term) => term.replace(/[^a-z0-9]/g, ''))
          .filter((term) => term.length >= 2 && !this.genericQueryTerms.has(term)),
      ),
    );
  }

  normalize(value: string): string {
    let normalized = value
      .replace(/<[^>]*>/g, ' ')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/\u0111/g, 'd')
      .replace(/\u0110/g, 'D')
      .toLowerCase();

    for (const [pattern, replacement] of TECH_TOKEN_REPLACEMENTS) {
      normalized = normalized.replace(pattern, replacement);
    }

    return normalized
      .replace(/[^a-z0-9\s-]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }
}
