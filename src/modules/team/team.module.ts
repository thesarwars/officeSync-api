import { Module } from '@nestjs/common';
import { TeamController } from './team.controller';
import { TeamService } from './team.service';
import { DatabaseModule } from '../../core/db';

/**
 * Team Module
 * Handles team and team membership management
 */
@Module({
  imports: [DatabaseModule],
  controllers: [TeamController],
  providers: [TeamService],
  exports: [TeamService],
})
export class TeamModule {}
