import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsString, IsOptional, IsInt, Min, Max } from 'class-validator';
import { Type } from 'class-transformer';
import { ProjectResponseDto } from '../../project/dto/project.dto';
import { TaskResponseDto } from '../../task/dto/task.dto';

/**
 * DTO for search query parameters
 */
export class SearchQueryDto {
  @ApiProperty({ description: 'Search query string to match against project/task names and identifiers' })
  @IsString()
  query: string;

  @ApiPropertyOptional({ description: 'Page number for pagination (optional)' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({
    description: 'Number of results per group (optional, range: 1-100, recommended: 10-15)',
    minimum: 1,
    maximum: 100,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

/**
 * Grouped search results with counts
 */
export class SearchResponseDto {
  @ApiProperty({ description: 'Total count of matching projects' })
  totalProjectsCount: number;

  @ApiProperty({ description: 'Total count of matching tasks' })
  totalTasksCount: number;

  @ApiProperty({ description: 'Array of matching projects', type: [ProjectResponseDto] })
  projects: ProjectResponseDto[];

  @ApiProperty({ description: 'Array of matching tasks', type: [TaskResponseDto] })
  tasks: TaskResponseDto[];

  @ApiPropertyOptional({ description: 'Current page number' })
  page?: number;

  @ApiPropertyOptional({ description: 'Results limit per group' })
  limit?: number;
}
