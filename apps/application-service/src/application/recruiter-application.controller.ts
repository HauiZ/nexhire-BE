import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  ApiErrorResponses,
  ApiSuccessResponse,
  AuthUser,
  CurrentUser,
  Roles,
  UserRole,
  MatchHrReview,
} from '@nexhire/shared';
import { ApplicationService } from './application.service';
import { ReviewWorkspaceService } from './review-workspace.service';
import {
  SaveReviewWorkspaceDto,
  SubmitSupportJudgmentsDto,
  ReviewSupportJudgmentsDto,
  SupportExportReadinessDto,
} from './dto/review-workspace.dto';
import { UpdateApplicationStageDto } from './dto/application-input.dto';
import {
  RecruiterApplicationQueryDto,
  RecruiterApplicationStatsQueryDto,
} from './dto/application-query.dto';
import {
  ApplicationCvDownloadDto,
  ApplicationResponseDto,
  ApplicationMatchingStatusDto,
  RecruiterApplicationStatsDto,
} from './dto/application-response.dto';
import { MatchRequestSnapshot } from './application-internal-client.service';

@ApiTags('recruiter-applications')
@Controller('recruiter/applications')
@Roles(UserRole.RECRUITER)
@ApiBearerAuth()
export class RecruiterApplicationController {
  constructor(
    private readonly applicationService: ApplicationService,
    private readonly workspace: ReviewWorkspaceService,
  ) {}

  @Get(':id/review-workspace')
  @ApiOperation({
    summary: 'Read private HR notes and interview sheet bound to matching snapshots',
  })
  @ApiErrorResponses({ statuses: [401, 403, 404, 503] })
  readWorkspace(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.workspace.read(user, id);
  }

  @Post(':id/review-workspace')
  @HttpCode(200)
  @ApiOperation({ summary: 'Save HR review and interview sheet with optimistic revision checking' })
  @ApiErrorResponses({ statuses: [400, 401, 403, 404, 409, 503] })
  saveWorkspace(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SaveReviewWorkspaceDto,
  ) {
    return this.workspace.save(user, id, dto);
  }

  @Post(':id/review-workspace/support-judgments')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Submit source-bound textual support feedback, separately from notes and hiring decisions',
  })
  @ApiErrorResponses({ statuses: [400, 401, 403, 404, 409, 503] })
  submitSupportJudgments(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SubmitSupportJudgmentsDto,
  ) {
    return this.workspace.submitSupportJudgments(user, id, dto);
  }

  @Post(':id/review-workspace/support-review')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Append a different HR reviewer decision on the exact support revision',
  })
  @ApiErrorResponses({ statuses: [400, 401, 403, 404, 409, 503] })
  reviewSupportJudgments(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReviewSupportJudgmentsDto,
  ) {
    return this.workspace.reviewSupportJudgments(user, id, dto);
  }

  @Post(':id/review-workspace/support-export-readiness')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Read an export denial manifest; consent, retention and source authority remain unresolved',
  })
  @ApiErrorResponses({ statuses: [400, 401, 403, 404, 409, 503] })
  supportExportReadiness(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SupportExportReadinessDto,
  ) {
    return this.workspace.supportExportReadiness(user, id, dto);
  }

  @Get()
  @ApiOperation({ summary: 'List applications for jobs owned by the recruiter company' })
  @ApiSuccessResponse(ApplicationResponseDto, { isArray: true, paginated: true })
  @ApiErrorResponses({ statuses: [401, 403, 500] })
  listCompany(@CurrentUser() user: AuthUser, @Query() query: RecruiterApplicationQueryDto) {
    return this.applicationService.listCompany(user, query);
  }

  @Get('stats')
  @ApiOperation({ summary: 'Get recruiter application stats for dashboard charts' })
  @ApiSuccessResponse(RecruiterApplicationStatsDto)
  @ApiErrorResponses({ statuses: [400, 401, 403, 500] })
  getStats(
    @CurrentUser() user: AuthUser,
    @Query() query: RecruiterApplicationStatsQueryDto,
  ): Promise<RecruiterApplicationStatsDto> {
    return this.applicationService.getRecruiterStats(user, query);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get application detail for the recruiter company' })
  @ApiSuccessResponse(ApplicationResponseDto)
  @ApiErrorResponses({ statuses: [401, 403, 404] })
  getCompanyApplication(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<ApplicationResponseDto> {
    return this.applicationService.getCompanyApplication(user, id);
  }

  @Get(':id/cv')
  @ApiOperation({ summary: 'Get a short-lived URL for the submitted CV' })
  @ApiSuccessResponse(ApplicationCvDownloadDto)
  @ApiErrorResponses({ statuses: [401, 403, 404, 503] })
  getCompanyCv(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<ApplicationCvDownloadDto> {
    return this.applicationService.getCompanyCvDownload(user, id);
  }

  @Get([':id/ranking-score', ':id/ai2-demo'])
  @ApiOperation({ summary: 'Read opt-in experimental relative ranking score; not percent fit' })
  @ApiErrorResponses({ statuses: [401, 403, 404, 503] })
  getCompanyAi2Demo(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<import('./ai2-demo.types').Ai2DemoScore | null> {
    return this.applicationService.getCompanyApplicationAi2Demo(user, id);
  }

  @Get(':id/ai2-pool')
  @ApiOperation({
    summary: 'Compare all active applications for the owned job; all-or-none experimental order',
  })
  getCompanyAi2Pool(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.applicationService.getCompanyApplicationAi2Pool(user, id);
  }

  @Get([':id/matching-evidence', ':id/hr-review'])
  @ApiOperation({
    summary: 'Read unverified evidence proposals separately from legacy matching scores',
  })
  @ApiErrorResponses({ statuses: [401, 403, 404, 503] })
  getCompanyHrReview(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<MatchHrReview | null> {
    return this.applicationService.getCompanyApplicationHrReview(user, id);
  }

  @Get(':id/matching-status')
  @ApiOperation({ summary: 'Read completion identity for the latest matching request' })
  @ApiSuccessResponse(ApplicationMatchingStatusDto)
  @ApiErrorResponses({ statuses: [401, 403, 404, 503] })
  getCompanyMatchingStatus(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<ApplicationMatchingStatusDto | null> {
    return this.applicationService.getCompanyApplicationMatchingStatus(user, id);
  }

  @Post([':id/matching-requests', ':id/match'])
  @ApiOperation({ summary: 'Request fresh matching evidence for a company-owned application' })
  @ApiSuccessResponse(Object, { status: 201 })
  @ApiErrorResponses({ statuses: [401, 403, 404, 503] })
  requestMatch(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<MatchRequestSnapshot> {
    return this.applicationService.requestCompanyApplicationMatch(user, id);
  }

  @Post(':id/ai-summary')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Generate a grounded HR summary and interview questions from AI1 evidence',
  })
  @ApiErrorResponses({ statuses: [400, 401, 403, 404, 503] })
  summarizeEvidence(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body?: { locale?: 'vi' | 'en' | 'ja'; forceRefresh?: boolean },
  ) {
    const locale =
      body?.locale === 'en' || body?.locale === 'ja' || body?.locale === 'vi'
        ? body.locale
        : 'vi';
    return this.applicationService.summarizeCompanyApplicationEvidence(user, id, {
      locale,
      forceRefresh: body?.forceRefresh === true,
    });
  }

  @Patch(':id/status')
  @HttpCode(200)
  @ApiOperation({ summary: 'Mark an application as offered or rejected' })
  @ApiSuccessResponse(ApplicationResponseDto)
  @ApiErrorResponses({ statuses: [400, 401, 403, 404, 409] })
  updateStage(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateApplicationStageDto,
  ): Promise<ApplicationResponseDto> {
    return this.applicationService.updateCompanyStage(user, id, dto);
  }
}

@ApiTags('recruiter-applications')
@Controller('recruiter/jobs')
@Roles(UserRole.RECRUITER)
@ApiBearerAuth()
export class RecruiterJobApplicationRankingsController {
  constructor(private readonly applicationService: ApplicationService) {}

  @Get(':jobId/application-rankings')
  @ApiOperation({
    summary: 'Read the relative review order for active applications on an owned job',
  })
  @ApiErrorResponses({ statuses: [400, 401, 403, 404, 503] })
  getApplicationRankings(
    @CurrentUser() user: AuthUser,
    @Param('jobId', ParseUUIDPipe) jobId: string,
  ) {
    return this.applicationService.getCompanyJobApplicationRankings(user, jobId);
  }

  @Post(':jobId/sync-matching')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Synchronize AI1 matching evidence for active applications on an owned job',
  })
  @ApiErrorResponses({ statuses: [400, 401, 403, 404, 503] })
  syncJobMatching(
    @CurrentUser() user: AuthUser,
    @Param('jobId', ParseUUIDPipe) jobId: string,
  ) {
    return this.applicationService.syncCompanyJobMatching(user, jobId);
  }
}
