import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  ValidateNested,
} from 'class-validator';

export class EvidenceSnippetInputDto {
  @IsString()
  @MaxLength(160)
  evidenceId!: string;

  @IsString()
  @MaxLength(80)
  source!: string;

  @IsString()
  @MaxLength(1500)
  text!: string;

  @IsOptional()
  @IsNumber()
  score?: number | null;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  reasonCodes?: string[];
}

export class EvidenceRequirementInputDto {
  @IsString()
  @MaxLength(160)
  requirementId!: string;

  @IsString()
  @MaxLength(1000)
  text!: string;

  @IsString()
  @MaxLength(60)
  retrievalStatus!: string;

  @IsArray()
  @ArrayMaxSize(5)
  @ValidateNested({ each: true })
  @Type(() => EvidenceSnippetInputDto)
  evidence!: EvidenceSnippetInputDto[];
}

export class SummarizeEvidenceDto {
  @IsUUID()
  applicationId!: string;

  @IsUUID()
  candidateId!: string;

  @IsOptional()
  @IsUUID()
  candidateCvId?: string | null;

  @IsString()
  @MaxLength(120)
  resultId!: string;

  @IsString()
  @MaxLength(200)
  jobTitle!: string;

  @IsOptional()
  @IsString()
  @MaxLength(150)
  candidateName?: string;

  @IsOptional()
  @IsIn(['vi', 'en', 'ja'])
  locale?: 'vi' | 'en' | 'ja';

  @IsArray()
  @ArrayMaxSize(40)
  @ValidateNested({ each: true })
  @Type(() => EvidenceRequirementInputDto)
  requirements!: EvidenceRequirementInputDto[];
}

export interface EvidenceSummaryPoint {
  text: string;
  requirementIds: string[];
}

export interface EvidenceInterviewQuestion {
  question: string;
  focus: string;
  requirementId: string | null;
}

export interface SummarizeEvidenceResponseDto {
  schemaVersion: 'hr-evidence-summary-v1';
  resultId: string;
  locale: 'vi' | 'en' | 'ja';
  provider: string;
  model: string;
  generatedAt: string;
  summary: string;
  strengths: EvidenceSummaryPoint[];
  gapsToVerify: EvidenceSummaryPoint[];
  interviewQuestions: EvidenceInterviewQuestion[];
  groundingNote: string;
}
