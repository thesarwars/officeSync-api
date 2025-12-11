import { Injectable, Inject, NotFoundException, BadRequestException, Logger } from '@nestjs/common';
import { Client } from '@microsoft/microsoft-graph-client';
import { DRIZZLE_CLIENT } from '../../core/db';
import type { Database } from '../../core/db';
import {
  CalendarEventDto,
  EventListResponseDto,
  ListEventsQueryDto,
  CreateEventDto,
  UpdateEventDto,
  RespondToEventDto,
  CalendarListDto,
  ResponseStatus,
  AttendeeDto,
  DateTimeTimeZoneDto,
} from './dto/calendar.dto';
import { TokenProviderType, TokenService } from '../token/token.service';

/**
 * Calendar Service
 * Handles Microsoft Outlook calendar operations via Graph API
 */
@Injectable()
export class CalendarService {
  private readonly logger = new Logger(CalendarService.name);

  constructor(
    @Inject(DRIZZLE_CLIENT) private db: Database,
    private tokenService: TokenService,
  ) {}

  /**
   * Get Graph API client for user
   */
  private async getGraphClient(userId: string): Promise<Client> {
    const accessToken = await this.tokenService.getAccessTokenForUser(userId, TokenProviderType.MICROSOFT);

    return Client.init({
      authProvider: (done) => {
        done(null, accessToken);
      },
    });
  }

  /**
   * List calendars
   */
  async getCalendars(userId: string): Promise<CalendarListDto> {
    const graphClient = await this.getGraphClient(userId);

    try {
      const response = await graphClient
        .api('/me/calendars')
        .select('id,name,color,isDefaultCalendar,canEdit,canShare,canViewPrivateItems,owner')
        .get();

      return {
        calendars: response.value || [],
      };
    } catch (error) {
      this.logger.error('Failed to fetch calendars', error);
      throw new BadRequestException('Failed to fetch calendars');
    }
  }

  /**
   * List calendar events with filters
   */
  async listEvents(userId: string, query: ListEventsQueryDto): Promise<EventListResponseDto> {
    const graphClient = await this.getGraphClient(userId);

    try {
      let request = graphClient
        .api('/me/calendar/events')
        .select(
          'id,subject,body,bodyPreview,start,end,location,attendees,organizer,' +
            'isOrganizer,isCancelled,isAllDay,sensitivity,showAs,isOnlineMeeting,' +
            'onlineMeeting,onlineMeetingUrl,recurrence,responseStatus,createdDateTime,' +
            'lastModifiedDateTime,webLink',
        );

      // Apply date range filter
      if (query.startDateTime && query.endDateTime) {
        request = request.filter(
          `start/dateTime ge '${query.startDateTime}' and end/dateTime le '${query.endDateTime}'`,
        );
      } else if (query.startDateTime) {
        request = request.filter(`start/dateTime ge '${query.startDateTime}'`);
      } else if (query.endDateTime) {
        request = request.filter(`end/dateTime le '${query.endDateTime}'`);
      }

      // Apply custom filter
      if (query.filter) {
        request = request.filter(query.filter);
      }

      // Pagination and sorting
      request = request
        .top(query.top || 50)
        .skip(query.skip || 0)
        .orderby('start/dateTime');

      const response = await request.get();

      const events: CalendarEventDto[] = (response.value || []).map((event: any) => this.mapGraphEventToDto(event));

      return {
        events,
        totalCount: response['@odata.count'] || events.length,
        nextLink: response['@odata.nextLink'],
      };
    } catch (error) {
      this.logger.error('Failed to list events', error);
      throw new BadRequestException('Failed to list events');
    }
  }

  /**
   * Get single event by ID
   */
  async getEvent(userId: string, eventId: string): Promise<CalendarEventDto> {
    const graphClient = await this.getGraphClient(userId);

    try {
      const event = await graphClient
        .api(`/me/calendar/events/${eventId}`)
        .select(
          'id,subject,body,bodyPreview,start,end,location,attendees,organizer,' +
            'isOrganizer,isCancelled,isAllDay,sensitivity,showAs,isOnlineMeeting,' +
            'onlineMeeting,onlineMeetingUrl,recurrence,responseStatus,createdDateTime,' +
            'lastModifiedDateTime,webLink',
        )
        .get();

      return this.mapGraphEventToDto(event);
    } catch (error) {
      this.logger.error('Failed to get event', error);
      throw new NotFoundException('Event not found');
    }
  }

  /**
   * Create new calendar event
   */
  async createEvent(userId: string, eventDto: CreateEventDto): Promise<CalendarEventDto> {
    const graphClient = await this.getGraphClient(userId);

    try {
      const eventPayload: any = {
        subject: eventDto.subject,
        body: {
          contentType: eventDto.bodyType || 'HTML',
          content: eventDto.body || '',
        },
        start: {
          dateTime: eventDto.start.dateTime,
          timeZone: eventDto.start.timeZone,
        },
        end: {
          dateTime: eventDto.end.dateTime,
          timeZone: eventDto.end.timeZone,
        },
        isAllDay: eventDto.isAllDay || false,
        sensitivity: eventDto.sensitivity || 'normal',
        showAs: eventDto.showAs || 'busy',
      };

      // Add location if provided
      if (eventDto.location) {
        eventPayload.location = {
          displayName: eventDto.location.displayName,
          address: eventDto.location.address ? { street: eventDto.location.address } : undefined,
          coordinates: eventDto.location.coordinates,
        };
      }

      // Add attendees if provided
      if (eventDto.attendees && eventDto.attendees.length > 0) {
        eventPayload.attendees = eventDto.attendees.map((att) => ({
          emailAddress: {
            address: att.email,
            name: att.name,
          },
          type: att.type,
        }));
      }

      // Add online meeting if requested
      if (eventDto.isOnlineMeeting) {
        eventPayload.isOnlineMeeting = true;
      }

      // Add recurrence if provided
      if (eventDto.recurrence) {
        eventPayload.recurrence = eventDto.recurrence;
      }

      const createdEvent = await graphClient.api('/me/calendar/events').post(eventPayload);

      return this.mapGraphEventToDto(createdEvent);
    } catch (error) {
      this.logger.error('Failed to create event', error);
      throw new BadRequestException('Failed to create event');
    }
  }

  /**
   * Update calendar event
   */
  async updateEvent(userId: string, eventId: string, eventDto: UpdateEventDto): Promise<CalendarEventDto> {
    const graphClient = await this.getGraphClient(userId);

    try {
      const updatePayload: any = {};

      if (eventDto.subject) updatePayload.subject = eventDto.subject;
      if (eventDto.body) {
        updatePayload.body = {
          contentType: eventDto.bodyType || 'HTML',
          content: eventDto.body,
        };
      }
      if (eventDto.start) updatePayload.start = eventDto.start;
      if (eventDto.end) updatePayload.end = eventDto.end;
      if (eventDto.location)
        updatePayload.location = {
          displayName: eventDto.location.displayName,
          address: eventDto.location.address ? { street: eventDto.location.address } : undefined,
          coordinates: eventDto.location.coordinates,
        };
      if (eventDto.attendees) {
        updatePayload.attendees = eventDto.attendees.map((att) => ({
          emailAddress: {
            address: att.email,
            name: att.name,
          },
          type: att.type,
        }));
      }
      if (eventDto.isAllDay !== undefined) updatePayload.isAllDay = eventDto.isAllDay;
      if (eventDto.sensitivity) updatePayload.sensitivity = eventDto.sensitivity;
      if (eventDto.showAs) updatePayload.showAs = eventDto.showAs;

      const updatedEvent = await graphClient.api(`/me/calendar/events/${eventId}`).patch(updatePayload);

      return this.mapGraphEventToDto(updatedEvent);
    } catch (error) {
      this.logger.error('Failed to update event', error);
      throw new BadRequestException('Failed to update event');
    }
  }

  /**
   * Delete calendar event
   */
  async deleteEvent(userId: string, eventId: string): Promise<void> {
    const graphClient = await this.getGraphClient(userId);

    try {
      await graphClient.api(`/me/calendar/events/${eventId}`).delete();
    } catch (error) {
      this.logger.error('Failed to delete event', error);
      throw new BadRequestException('Failed to delete event');
    }
  }

  /**
   * Respond to event invitation
   */
  async respondToEvent(userId: string, eventId: string, respondDto: RespondToEventDto): Promise<void> {
    const graphClient = await this.getGraphClient(userId);

    try {
      let endpoint: string;

      switch (respondDto.response) {
        case ResponseStatus.ACCEPTED:
          endpoint = `/me/calendar/events/${eventId}/accept`;
          break;
        case ResponseStatus.DECLINED:
          endpoint = `/me/calendar/events/${eventId}/decline`;
          break;
        case ResponseStatus.TENTATIVELY_ACCEPTED:
          endpoint = `/me/calendar/events/${eventId}/tentativelyAccept`;
          break;
        default:
          throw new BadRequestException('Invalid response type');
      }

      await graphClient.api(endpoint).post({
        comment: respondDto.comment || '',
        sendResponse: respondDto.sendResponse !== false,
      });
    } catch (error) {
      this.logger.error('Failed to respond to event', error);
      throw new BadRequestException('Failed to respond to event');
    }
  }

  /**
   * Map Graph API event to DTO
   */
  private mapGraphEventToDto(graphEvent: any): CalendarEventDto {
    const mapAttendee = (attendee: any): AttendeeDto => ({
      email: attendee.emailAddress.address,
      name: attendee.emailAddress.name,
      type: attendee.type,
      status: attendee.status?.response || 'notResponded',
    });

    return {
      id: graphEvent.id,
      subject: graphEvent.subject,
      body: graphEvent.body,
      start: {
        dateTime: graphEvent.start.dateTime,
        timeZone: graphEvent.start.timeZone,
      },
      end: {
        dateTime: graphEvent.end.dateTime,
        timeZone: graphEvent.end.timeZone,
      },
      attendees: (graphEvent.attendees || []).map(mapAttendee),
      location: graphEvent.location
        ? {
            displayName: graphEvent.location.displayName || '',
            address: graphEvent.location.address?.street,
            coordinates: graphEvent.location.coordinates,
          }
        : { displayName: '' },
      onlineMeeting: graphEvent.onlineMeeting
        ? {
            joinUrl: graphEvent.onlineMeeting.joinUrl || graphEvent.onlineMeetingUrl,
            conferenceId: graphEvent.onlineMeeting.conferenceId,
            tollNumber: graphEvent.onlineMeeting.tollNumber,
          }
        : undefined,
      isOrganizer: graphEvent.isOrganizer,
      organizer: {
        email: graphEvent.organizer.emailAddress.address,
        name: graphEvent.organizer.emailAddress.name,
      },
      sensitivity: graphEvent.sensitivity,
      showAs: graphEvent.showAs,
      isAllDay: graphEvent.isAllDay,
      isCancelled: graphEvent.isCancelled,
      isOnlineMeeting: graphEvent.isOnlineMeeting,
      recurrence: graphEvent.recurrence,
      responseStatus: graphEvent.responseStatus?.response || 'notResponded',
      createdDateTime: new Date(graphEvent.createdDateTime),
      lastModifiedDateTime: new Date(graphEvent.lastModifiedDateTime),
      webLink: graphEvent.webLink,
    };
  }
}
