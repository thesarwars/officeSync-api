import { Controller, Get, Query } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth } from '@nestjs/swagger';
import { CurrentTenant, CurrentUser, type JwtPayload } from '../../common/decorators';
import { SearchService } from './search.service';
import { SearchQueryDto, SearchResponseDto } from './dto/search.dto';

/**
 * Search Controller
 * Handles global search endpoints for projects and tasks
 */
@ApiTags('Search')
@ApiBearerAuth()
@Controller('search')
export class SearchController {
  constructor(private readonly searchService: SearchService) {}

  /**
   * Global search across projects and tasks
   * Searches in project/task names and identifiers
   * Returns grouped results with counts
   */
  @Get()
  @ApiOperation({ summary: 'Search projects and tasks globally' })
  @ApiResponse({ status: 200, description: 'Search results with grouped data and counts', type: SearchResponseDto })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  async search(@CurrentTenant() tenantId: string, @Query() searchDto: SearchQueryDto): Promise<SearchResponseDto> {
    return this.searchService.search(tenantId, searchDto);
  }
}
