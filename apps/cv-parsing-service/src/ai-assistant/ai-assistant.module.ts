import { HttpModule } from '@nestjs/axios';
import { Module } from '@nestjs/common';
import { AiManagementModule } from '../ai-management/ai-management.module';
import { AiAssistantController } from './ai-assistant.controller';
import { AiAssistantService } from './ai-assistant.service';

@Module({
  imports: [HttpModule, AiManagementModule],
  controllers: [AiAssistantController],
  providers: [AiAssistantService],
  exports: [AiAssistantService],
})
export class AiAssistantModule {}
