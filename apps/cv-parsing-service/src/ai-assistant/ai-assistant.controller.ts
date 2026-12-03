import { Body, Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { InternalServiceTokenGuard, Public } from '@nexhire/shared';
import { AiAssistantService } from './ai-assistant.service';
import {
  SummarizeEvidenceDto,
  SummarizeEvidenceResponseDto,
} from './dto/summarize-evidence.dto';

@ApiExcludeController()
@Controller('internal/ai-assistant')
@Public()
@UseGuards(InternalServiceTokenGuard)
export class AiAssistantController {
  constructor(private readonly aiAssistantService: AiAssistantService) {}

  @Post('summarize-evidence')
  @HttpCode(200)
  summarizeEvidence(@Body() dto: SummarizeEvidenceDto): Promise<SummarizeEvidenceResponseDto> {
    return this.aiAssistantService.summarizeEvidence(dto);
  }
}
