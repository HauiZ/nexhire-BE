import { HttpService } from '@nestjs/axios';
import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { GoogleGenerativeAI } from '@google/generative-ai';
import { AxiosError } from 'axios';
import { firstValueFrom } from 'rxjs';
import { ERROR_CODES } from '@nexhire/shared';
import { AiManagementService, AiUsageTokens } from '../ai-management/ai-management.service';
import { CvParseContext, CvParseProvider } from '../cv-parsing/entities/cv-parsing.enum';
import {
  EvidenceInterviewQuestion,
  EvidenceSummaryPoint,
  SummarizeEvidenceDto,
  SummarizeEvidenceResponseDto,
} from './dto/summarize-evidence.dto';

interface RawSummaryJson {
  summary?: unknown;
  strengths?: unknown;
  gapsToVerify?: unknown;
  interviewQuestions?: unknown;
}

interface OpenAiResponsesPayload {
  output_text?: string;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    total_tokens?: number;
    prompt_tokens?: number;
    completion_tokens?: number;
  };
  output?: Array<{
    content?: Array<{
      type?: string;
      text?: string;
    }>;
  }>;
}

const GROUNDING_NOTES: Record<'vi' | 'en' | 'ja', string> = {
  vi: 'Tóm tắt được tổng hợp từ các đoạn bằng chứng AI1 (M1) đã truy hồi; không tự sinh điểm phù hợp hay quyết định tuyển dụng.',
  en: 'Summary is synthesized strictly from retrieved AI1 (M1) evidence passages; it does not invent fit percentages or hiring decisions.',
  ja: '要約はAI1（M1）が抽出した根拠のみに基づいており、適合率や採否判断を生成するものではありません。',
};

const SUMMARY_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    summary: { type: 'string' },
    strengths: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          text: { type: 'string' },
          requirementIds: { type: 'array', items: { type: 'string' } },
        },
        required: ['text', 'requirementIds'],
      },
    },
    gapsToVerify: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          text: { type: 'string' },
          requirementIds: { type: 'array', items: { type: 'string' } },
        },
        required: ['text', 'requirementIds'],
      },
    },
    interviewQuestions: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          question: { type: 'string' },
          focus: { type: 'string' },
          requirementId: { type: ['string', 'null'] },
        },
        required: ['question', 'focus', 'requirementId'],
      },
    },
  },
  required: ['summary', 'strengths', 'gapsToVerify', 'interviewQuestions'],
} as const;

@Injectable()
export class AiAssistantService {
  private readonly logger = new Logger(AiAssistantService.name);

  constructor(
    private readonly httpService: HttpService,
    private readonly configService: ConfigService,
    private readonly aiManagementService: AiManagementService,
  ) {}

  async summarizeEvidence(dto: SummarizeEvidenceDto): Promise<SummarizeEvidenceResponseDto> {
    const locale = dto.locale ?? 'vi';
    const runtime = await this.aiManagementService.getRuntimeConfig();
    const provider = runtime.activeProvider;
    const model =
      provider === CvParseProvider.OPENAI ? runtime.openAiModel : runtime.geminiModel;
    const prompt = this.buildPrompt(dto, locale);
    const startedAt = Date.now();

    try {
      const { raw, tokens } =
        provider === CvParseProvider.OPENAI
          ? await this.callOpenAi(prompt, model)
          : await this.callGemini(prompt, model);

      const validRequirementIds = new Set(dto.requirements.map((item) => item.requirementId));
      const normalized = this.normalizeOutput(raw, validRequirementIds, locale);

      await this.aiManagementService.recordUsage({
        parseRequestId: null,
        candidateId: dto.candidateId,
        candidateCvId: dto.candidateCvId ?? null,
        context: CvParseContext.MATCHING_APPLICATION,
        provider,
        model,
        operation: 'EVIDENCE_SUMMARY',
        status: 'SUCCEEDED',
        latencyMs: Date.now() - startedAt,
        tokens,
        metadata: {
          applicationId: dto.applicationId,
          matchingResultId: dto.resultId,
          requirementCount: dto.requirements.length,
          locale,
        },
      });

      return {
        schemaVersion: 'hr-evidence-summary-v1',
        resultId: dto.resultId,
        locale,
        provider,
        model,
        generatedAt: new Date().toISOString(),
        ...normalized,
        groundingNote: GROUNDING_NOTES[locale],
      };
    } catch (error) {
      await this.aiManagementService.recordUsage({
        parseRequestId: null,
        candidateId: dto.candidateId,
        candidateCvId: dto.candidateCvId ?? null,
        context: CvParseContext.MATCHING_APPLICATION,
        provider,
        model,
        operation: 'EVIDENCE_SUMMARY',
        status: 'FAILED',
        latencyMs: Date.now() - startedAt,
        errorCode: ERROR_CODES.AI.SERVICE_UNAVAILABLE,
        errorMessage: error instanceof Error ? error.message.slice(0, 300) : 'Unknown error',
        metadata: { applicationId: dto.applicationId, matchingResultId: dto.resultId, locale },
      });

      if (error instanceof ServiceUnavailableException) {
        throw error;
      }
      this.logger.error(`Evidence summary failed: ${(error as Error).message}`);
      throw new ServiceUnavailableException({
        code: ERROR_CODES.AI.SERVICE_UNAVAILABLE,
        message: 'AI summary service is temporarily unavailable',
      });
    }
  }

  private buildPrompt(dto: SummarizeEvidenceDto, locale: 'vi' | 'en' | 'ja'): string {
    const languageName =
      locale === 'vi' ? 'Vietnamese' : locale === 'ja' ? 'Japanese' : 'English';
    const compactRequirements = dto.requirements.map((req, idx) => ({
      index: idx + 1,
      requirementId: req.requirementId,
      requirement: req.text,
      retrievalStatus: req.retrievalStatus,
      evidence: req.evidence.slice(0, 3).map((hit) => ({
        source: hit.source,
        similarityOutOf100: hit.score ?? null,
        text: hit.text.slice(0, 400),
        flags: (hit.reasonCodes ?? []).filter((code) =>
          ['EXPLICIT_NEGATION_CUE', 'TOOL_MENTION_WITH_NEGATION_REQUIRES_REVIEW'].includes(code),
        ),
      })),
    }));

    return [
      `You are an HR recruiting copilot summarizing retrieved CV evidence for the role "${dto.jobTitle}".`,
      `Write ALL text fields strictly in ${languageName}.`,
      'STRICT RULES:',
      '1. Ground EVERY statement strictly in the provided requirement/evidence JSON. Never invent skills, years of experience, or facts not present in the evidence.',
      '2. NEVER output any fit percentage (no "%"), pass/fail verdict, or hiring recommendation (do not say hire/reject).',
      '3. Be concise, natural, and actionable for an HR reviewer.',
      '4. Return valid JSON matching exactly: { "summary": string, "strengths": [{ "text": string, "requirementIds": string[] }], "gapsToVerify": [{ "text": string, "requirementIds": string[] }], "interviewQuestions": [{ "question": string, "focus": string, "requirementId": string | null }] }.',
      '5. Limits: summary = 2-3 concise sentences; strengths = 2-4 items; gapsToVerify = 1-4 items (requirements lacking evidence, or needing production/duration verification, or having negation flags); interviewQuestions = 3-4 practical interview questions targeting gapsToVerify.',
      '6. Only reference requirementId values that exist in the input.',
      '',
      'INPUT EVIDENCE JSON:',
      JSON.stringify(compactRequirements),
    ].join('\n');
  }

  private async callGemini(
    prompt: string,
    modelName: string,
  ): Promise<{ raw: RawSummaryJson; tokens?: AiUsageTokens }> {
    const apiKey = this.configService.get<string>('cvParsingService.gemini.apiKey');
    if (!apiKey) {
      throw new ServiceUnavailableException({
        code: ERROR_CODES.AI.SERVICE_UNAVAILABLE,
        message: 'Gemini API key is not configured',
      });
    }

    const client = new GoogleGenerativeAI(apiKey);
    const model = client.getGenerativeModel({
      model: modelName,
      generationConfig: {
        maxOutputTokens: 1536,
        temperature: 0.2,
        responseMimeType: 'application/json',
      },
    });

    const result = await model.generateContent([prompt]);
    const text = result.response.text();
    const meta = result.response.usageMetadata;
    return {
      raw: this.parseJsonObject(text),
      tokens: meta
        ? {
            inputTokens: meta.promptTokenCount ?? null,
            outputTokens: meta.candidatesTokenCount ?? null,
            totalTokens: meta.totalTokenCount ?? null,
          }
        : undefined,
    };
  }

  private async callOpenAi(
    prompt: string,
    modelName: string,
  ): Promise<{ raw: RawSummaryJson; tokens?: AiUsageTokens }> {
    const apiKey = this.configService.get<string>('cvParsingService.openai.apiKey');
    if (!apiKey) {
      throw new ServiceUnavailableException({
        code: ERROR_CODES.AI.SERVICE_UNAVAILABLE,
        message: 'OpenAI API key is not configured',
      });
    }

    const baseUrl = this.configService.get<string>(
      'cvParsingService.openai.baseUrl',
      'https://modelapi.vn/v1',
    );
    const timeout = this.configService.get<number>('cvParsingService.openai.timeoutMs', 60000);
    try {
      const response = await firstValueFrom(
        this.httpService.post<OpenAiResponsesPayload>(
          `${baseUrl}/responses`,
          {
            model: modelName,
            input: [{ role: 'user', content: [{ type: 'input_text', text: prompt }] }],
            max_output_tokens: 1536,
            text: {
              format: {
                type: 'json_schema',
                name: 'hr_evidence_summary',
                strict: true,
                schema: SUMMARY_JSON_SCHEMA,
              },
            },
          },
          {
            timeout,
            headers: {
              Authorization: `Bearer ${apiKey}`,
              'Content-Type': 'application/json',
            },
          },
        ),
      );

      const body = response.data;
      const text =
        body.output_text ??
        body.output
          ?.flatMap((item) => item.content ?? [])
          .find((part) => typeof part.text === 'string')?.text ??
        '';
      const usage = body.usage;
      return {
        raw: this.parseJsonObject(text),
        tokens: usage
          ? {
              inputTokens: usage.input_tokens ?? usage.prompt_tokens ?? null,
              outputTokens: usage.output_tokens ?? usage.completion_tokens ?? null,
              totalTokens: usage.total_tokens ?? null,
            }
          : undefined,
      };
    } catch (error) {
      const detail = error instanceof AxiosError ? error.message : String(error);
      this.logger.error(`OpenAI evidence summary request failed: ${detail}`);
      throw new ServiceUnavailableException({
        code: ERROR_CODES.AI.SERVICE_UNAVAILABLE,
        message: 'AI summary service is temporarily unavailable',
      });
    }
  }

  private parseJsonObject(text: string): RawSummaryJson {
    const cleaned = text
      .replace(/^```json\s*/i, '')
      .replace(/^```\s*/i, '')
      .replace(/```$/i, '')
      .trim();
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    const slice = start >= 0 && end > start ? cleaned.slice(start, end + 1) : cleaned;
    return JSON.parse(slice) as RawSummaryJson;
  }

  private normalizeOutput(
    raw: RawSummaryJson,
    validRequirementIds: Set<string>,
    locale: 'vi' | 'en' | 'ja',
  ): {
    summary: string;
    strengths: EvidenceSummaryPoint[];
    gapsToVerify: EvidenceSummaryPoint[];
    interviewQuestions: EvidenceInterviewQuestion[];
  } {
    const normalizePoints = (input: unknown): EvidenceSummaryPoint[] => {
      if (!Array.isArray(input)) return [];
      return input
        .map((item) => {
          if (!item || typeof item !== 'object') return null;
          const record = item as Record<string, unknown>;
          const text = typeof record.text === 'string' ? record.text.trim() : '';
          if (!text) return null;
          const requirementIds = Array.isArray(record.requirementIds)
            ? record.requirementIds.filter(
                (id): id is string => typeof id === 'string' && validRequirementIds.has(id),
              )
            : [];
          return { text, requirementIds };
        })
        .filter((item): item is EvidenceSummaryPoint => item !== null)
        .slice(0, 5);
    };

    const normalizeQuestions = (input: unknown): EvidenceInterviewQuestion[] => {
      if (!Array.isArray(input)) return [];
      return input
        .map((item) => {
          if (!item || typeof item !== 'object') return null;
          const record = item as Record<string, unknown>;
          const question = typeof record.question === 'string' ? record.question.trim() : '';
          if (!question) return null;
          const focus = typeof record.focus === 'string' ? record.focus.trim() : '';
          const reqId =
            typeof record.requirementId === 'string' && validRequirementIds.has(record.requirementId)
              ? record.requirementId
              : null;
          return { question, focus, requirementId: reqId };
        })
        .filter((item): item is EvidenceInterviewQuestion => item !== null)
        .slice(0, 5);
    };

    const fallbackSummary =
      locale === 'vi'
        ? 'Đã tổng hợp dữ liệu bằng chứng AI1 cho hồ sơ này. Vui lòng đối chiếu chi tiết từng yêu cầu bên dưới.'
        : locale === 'ja'
          ? 'AI1の根拠データを要約しました。以下の各要件の詳細をご確認ください。'
          : 'AI1 evidence has been summarized for this application. Review individual requirement passages below.';

    return {
      summary:
        typeof raw.summary === 'string' && raw.summary.trim()
          ? raw.summary.trim()
          : fallbackSummary,
      strengths: normalizePoints(raw.strengths),
      gapsToVerify: normalizePoints(raw.gapsToVerify),
      interviewQuestions: normalizeQuestions(raw.interviewQuestions),
    };
  }
}
