import { IsOptional, IsString } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { PaginationDto } from './pagination.dto';

/**
 * SearchDto
 * Extends pagination with search capabilities
 */
export class SearchDto extends PaginationDto {
  @ApiPropertyOptional({
    description: 'Search query string',
    example: 'project name',
  })
  @IsOptional()
  @IsString()
  search?: string;

  @ApiPropertyOptional({
    description: 'Filter by status',
    example: 'active',
  })
  @IsOptional()
  @IsString()
  status?: string;

  @ApiPropertyOptional({
    description: 'Filter by priority',
    enum: ['low', 'medium', 'high'],
  })
  @IsOptional()
  @IsString()
  priority?: string;
}
