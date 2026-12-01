import { JobSearchTextService } from '../search/job-search-text.service';

describe('JobSearchTextService', () => {
  let service: JobSearchTextService;

  beforeEach(() => {
    service = new JobSearchTextService();
  });

  it('builds a tsquery from natural Vietnamese search text and expands synonyms', () => {
    expect(service.buildTsQuery('kỹ năng Nestjs')).toBe('(nest:* | nestjs:*)');
  });

  it('joins multiple meaningful terms with AND by default and OR when requested', () => {
    expect(service.buildTsQuery('Backend NestJS PostgreSQL')).toBe(
      '(be:* | backend:*) & (nest:* | nestjs:*) & (pg:* | postgres:* | postgresql:*)',
    );
    expect(service.buildTsQuery('Backend NestJS PostgreSQL', 'or')).toBe(
      '(be:* | backend:*) | (nest:* | nestjs:*) | (pg:* | postgres:* | postgresql:*)',
    );
  });

  it('preserves C++, C#, .NET, and Node.js technical tokens in normalization and tsquery', () => {
    expect(service.normalize('Node.js, C#, C++, ASP.NET')).toBe('nodejs csharp cpp aspnet dotnet');
    expect(service.buildTsQuery('Node.js C# C++')).toBe('(node:* | nodejs:*) & csharp:* & cpp:*');
  });

  it('normalizes skills and parses comma-separated skill queries consistently', () => {
    expect(service.parseSkillQuery('C++, Node.js, Go')).toEqual(['cpp', 'nodejs', 'go']);
  });

  it('builds fuzzy query text stripped of generic stop words', () => {
    expect(service.buildFuzzyQuery('tìm việc Reacjs Pyhton')).toBe('reacjs pyhton');
  });

  it('escapes regex metacharacters safely', () => {
    expect(service.escapeRegex('c++ (test)')).toBe('c\\+\\+ \\(test\\)');
  });
});
