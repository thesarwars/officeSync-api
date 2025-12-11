import { Controller, Get, Post, Body, Param, ParseUUIDPipe } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth, ApiParam } from '@nestjs/swagger';
import { ActivityService } from './activity.service';
import { CreateActivityDto, ActivityResponseDto } from './dto/activity.dto';
import { CurrentTenant, CurrentUser, type JwtPayload } from '../../common/decorators';

/**
 * Activity Controller
 * Handles HTTP requests for activity logging
 * Activities are typically accessed via project and task endpoints
 *
 * Protected by global JwtAuthGuard and TenantGuard.
 */
@ApiTags('Activities')
@ApiBearerAuth()
@Controller('activities')
export class ActivityController {
  constructor(private readonly service: ActivityService) {}

  /**
   * Log a new activity
   */
  @Post()
  @ApiOperation({
    summary: 'Log a new activity',
    description: 'Create a new activity log entry',
  })
  @ApiResponse({
    status: 201,
    description: 'Activity logged successfully',
    type: ActivityResponseDto,
  })
  async log(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Body() createDto: CreateActivityDto,
  ): Promise<ActivityResponseDto> {
    return this.service.log(tenantId, user.id, createDto);
  }

  /**
   * Get a single activity by ID
   */
  @Get(':id')
  @ApiOperation({
    summary: 'Get activity by ID',
    description: 'Retrieve a single activity by its ID',
  })
  @ApiParam({ name: 'id', description: 'Activity UUID' })
  @ApiResponse({
    status: 200,
    description: 'Activity retrieved successfully',
    type: ActivityResponseDto,
  })
  @ApiResponse({ status: 404, description: 'Activity not found' })
  async findOne(
    @CurrentTenant() tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<ActivityResponseDto> {
    return this.service.findOne(tenantId, id);
  }
}
