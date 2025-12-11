import { Controller, Get, Post, Patch, Delete, Param, Query, Body, HttpCode, HttpStatus } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth, ApiParam } from '@nestjs/swagger';
import { CalendarService } from './calendar.service';
import { CurrentUser } from '../../common/decorators';
import type { UserPayload } from '../auth/dto/auth.dto';
import {
  CalendarEventDto,
  EventListResponseDto,
  ListEventsQueryDto,
  CreateEventDto,
  UpdateEventDto,
  RespondToEventDto,
  CalendarListDto,
} from './dto/calendar.dto';

/**
 * Calendar Controller
 * Handles Microsoft Outlook calendar operations
 *
 * Note: All endpoints require authentication and calendar integration
 */
@ApiTags('Calendar')
@Controller('calendar')
@ApiBearerAuth()
export class CalendarController {
  constructor(private readonly calendarService: CalendarService) {}

  /**
   * Get calendars
   */
  @Get()
  @ApiOperation({
    summary: 'Get calendars',
    description: 'Retrieve all calendars for the user',
  })
  @ApiResponse({
    status: 200,
    description: 'Calendars retrieved successfully',
    type: CalendarListDto,
  })
  async getCalendars(@CurrentUser() user: UserPayload): Promise<CalendarListDto> {
    return this.calendarService.getCalendars(user.id);
  }

  /**
   * List calendar events
   */
  @Get('events')
  @ApiOperation({
    summary: 'List calendar events',
    description: 'List calendar events with optional date range filters',
  })
  @ApiResponse({
    status: 200,
    description: 'Events retrieved successfully',
    type: EventListResponseDto,
  })
  async listEvents(
    @CurrentUser() user: UserPayload,
    @Query() query: ListEventsQueryDto,
  ): Promise<EventListResponseDto> {
    return this.calendarService.listEvents(user.id, query);
  }

  /**
   * Get single event
   */
  @Get('events/:id')
  @ApiOperation({
    summary: 'Get single event',
    description: 'Retrieve a single calendar event by ID',
  })
  @ApiParam({ name: 'id', description: 'Event ID' })
  @ApiResponse({
    status: 200,
    description: 'Event retrieved successfully',
    type: CalendarEventDto,
  })
  async getEvent(@CurrentUser() user: UserPayload, @Param('id') eventId: string): Promise<CalendarEventDto> {
    return this.calendarService.getEvent(user.id, eventId);
  }

  /**
   * Create new event
   */
  // @Post('events')
  // @ApiOperation({
  //   summary: 'Create calendar event',
  //   description: 'Create a new calendar event',
  // })
  // @ApiResponse({
  //   status: 201,
  //   description: 'Event created successfully',
  //   type: CalendarEventDto,
  // })
  // async createEvent(@CurrentUser() user: UserPayload, @Body() eventDto: CreateEventDto): Promise<CalendarEventDto> {
  //   return this.calendarService.createEvent(user.id, eventDto);
  // }

  /**
   * Update event
   */
  // @Patch('events/:id')
  // @ApiOperation({
  //   summary: 'Update calendar event',
  //   description: 'Update an existing calendar event',
  // })
  // @ApiParam({ name: 'id', description: 'Event ID' })
  // @ApiResponse({
  //   status: 200,
  //   description: 'Event updated successfully',
  //   type: CalendarEventDto,
  // })
  // async updateEvent(
  //   @CurrentUser() user: UserPayload,
  //   @Param('id') eventId: string,
  //   @Body() eventDto: UpdateEventDto,
  // ): Promise<CalendarEventDto> {
  //   return this.calendarService.updateEvent(user.id, eventId, eventDto);
  // }

  /**
   * Delete event
   */
  // @Delete('events/:id')
  // @HttpCode(HttpStatus.NO_CONTENT)
  // @ApiOperation({
  //   summary: 'Delete calendar event',
  //   description: 'Delete a calendar event',
  // })
  // @ApiParam({ name: 'id', description: 'Event ID' })
  // @ApiResponse({
  //   status: 204,
  //   description: 'Event deleted successfully',
  // })
  // async deleteEvent(@CurrentUser() user: UserPayload, @Param('id') eventId: string): Promise<void> {
  //   return this.calendarService.deleteEvent(user.id, eventId);
  // }

  /**
   * Respond to event invitation
   */
  @Post('events/:id/respond')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Respond to event invitation',
    description: 'Accept, decline, or tentatively accept a meeting invitation',
  })
  @ApiParam({ name: 'id', description: 'Event ID' })
  @ApiResponse({
    status: 204,
    description: 'Response sent successfully',
  })
  async respondToEvent(
    @CurrentUser() user: UserPayload,
    @Param('id') eventId: string,
    @Body() respondDto: RespondToEventDto,
  ): Promise<void> {
    return this.calendarService.respondToEvent(user.id, eventId, respondDto);
  }
}
