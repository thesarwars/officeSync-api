import { Controller } from '@nestjs/common';
import { ApiTags, ApiBearerAuth } from '@nestjs/swagger';
import { ActivityService } from './activity.service';

/**
 * Activity Controller
 * Activities are accessed via project and task endpoints
 * This controller exists for future extensibility
 *
 * Protected by global JwtAuthGuard and TenantGuard.
 */
@ApiTags('Activities')
@ApiBearerAuth()
@Controller('activities')
export class ActivityController {
  constructor(private readonly service: ActivityService) {}

  // Activities are accessed via:
  // - GET /projects/:id/activities
  // - GET /tasks/:id/activities
  // Activity logging is done automatically by services
}
