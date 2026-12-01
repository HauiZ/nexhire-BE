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
  ['qa', 'tester'],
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

@Injectable()
export class JobSearchTextService {
  private readonly genericQueryTerms = new Set([
    'cong',
    'job',
    'ky',
    'lam',
    'nang',
    'nghe',
    'tim',
    'tuyen',
    'viec',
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
    const terms = this.extractSearchTerms(value);
    if (terms.length === 0) {
      return '';
    }
    const operator = mode === 'or' ? ' | ' : ' & ';
    return terms
      .map((term) => {
        const synonyms = SYNONYM_MAP.get(term);
        if (synonyms && synonyms.length > 1) {
          const expanded = synonyms.map((syn) => `${syn.replace(/'/g, "''")}:*`).join(' | ');
          return `(${expanded})`;
        }
        return `${term.replace(/'/g, "''")}:*`;
      })
      .join(operator);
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
