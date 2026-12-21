import { ServiceUnavailableException } from '@nestjs/common';
import { of } from 'rxjs';
import { AiAssistantService } from '../ai-assistant.service';
import { CvParseProvider } from '../../cv-parsing/entities/cv-parsing.enum';

describe('AiAssistantService', () => {
  const baseInput = {
    applicationId: '11111111-1111-4111-8111-111111111111',
    candidateId: '22222222-2222-4222-8222-222222222222',
    candidateCvId: '33333333-3333-4333-8333-333333333333',
    resultId: '44444444-4444-4444-8444-444444444444',
    jobTitle: 'Backend Developer',
    locale: 'vi' as const,
    requirements: [
      {
        requirementId: 'req-1',
        text: 'Kinh nghiệm xây dựng API bằng NestJS và PostgreSQL',
        retrievalStatus: 'CANDIDATE_EVIDENCE',
        evidence: [
          {
            evidenceId: 'experiences/0',
            source: 'experience',
            text: 'Phát triển REST API bằng NestJS và PostgreSQL trong 2 năm.',
            score: 82.5,
            reasonCodes: [],
          },
        ],
      },
      {
        requirementId: 'req-2',
        text: 'Kinh nghiệm triển khai Kubernetes production',
        retrievalStatus: 'NO_EVIDENCE',
        evidence: [],
      },
    ],
  };

  it('summarizes grounded evidence via OpenAI provider, strips unknown requirementIds, and records usage', async () => {
    const httpService = {
      post: jest.fn().mockReturnValue(
        of({
          data: {
            output_text: JSON.stringify({
              summary: 'Ứng viên có bằng chứng trực tiếp về NestJS và PostgreSQL, chưa thấy bằng chứng Kubernetes.',
              strengths: [
                { text: 'Có kinh nghiệm phát triển API NestJS và PostgreSQL.', requirementIds: ['req-1', 'unknown-id'] },
              ],
              gapsToVerify: [
                { text: 'Chưa thấy bằng chứng triển khai Kubernetes production.', requirementIds: ['req-2'] },
              ],
              interviewQuestions: [
                {
                  question: 'Bạn đã từng triển khai ứng dụng lên Kubernetes hoặc môi trường container nào chưa?',
                  focus: 'Kiểm chứng triển khai production',
                  requirementId: 'req-2',
                },
              ],
            }),
            usage: { input_tokens: 420, output_tokens: 180, total_tokens: 600 },
          },
        }),
      ),
    };
    const configService = {
      get: jest.fn((key: string, fallback?: unknown) => {
        if (key === 'cvParsingService.openai.apiKey') return 'test-key';
        return fallback;
      }),
    };
    const aiManagementService = {
      getRuntimeConfig: jest.fn().mockResolvedValue({
        activeProvider: CvParseProvider.OPENAI,
        geminiModel: 'gemini-3.5-flash',
        openAiModel: 'gpt-6-luna',
      }),
      recordUsage: jest.fn().mockResolvedValue(undefined),
    };

    const service = new AiAssistantService(
      httpService as never,
      configService as never,
      aiManagementService as never,
    );

    const result = await service.summarizeEvidence(baseInput);

    expect(result.schemaVersion).toBe('hr-evidence-summary-v1');
    expect(result.resultId).toBe(baseInput.resultId);
    expect(result.strengths[0].requirementIds).toEqual(['req-1']);
    expect(result.gapsToVerify).toHaveLength(1);
    expect(result.interviewQuestions[0].requirementId).toBe('req-2');
    expect(result.groundingNote).toContain('AI1');
    expect(aiManagementService.recordUsage).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: 'EVIDENCE_SUMMARY',
        status: 'SUCCEEDED',
        parseRequestId: null,
        metadata: expect.objectContaining({ matchingResultId: baseInput.resultId }),
        tokens: { inputTokens: 420, outputTokens: 180, totalTokens: 600 },
      }),
    );
  });

  it('throws ServiceUnavailableException and records failure when provider key is missing', async () => {
    const httpService = { post: jest.fn() };
    const configService = { get: jest.fn().mockReturnValue(undefined) };
    const aiManagementService = {
      getRuntimeConfig: jest.fn().mockResolvedValue({
        activeProvider: CvParseProvider.GEMINI,
        geminiModel: 'gemini-3.5-flash',
        openAiModel: 'gpt-6-luna',
      }),
      recordUsage: jest.fn().mockResolvedValue(undefined),
    };

    const service = new AiAssistantService(
      httpService as never,
      configService as never,
      aiManagementService as never,
    );

    await expect(service.summarizeEvidence(baseInput)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(aiManagementService.recordUsage).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: 'EVIDENCE_SUMMARY',
        status: 'FAILED',
        parseRequestId: null,
        metadata: expect.objectContaining({ matchingResultId: baseInput.resultId }),
      }),
    );
  });
});
