import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsString,
  IsOptional,
  IsArray,
  IsEmail,
  IsBoolean,
  IsEnum,
  IsDateString,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

/**
 * Response status enum
 */
export enum ResponseStatus {
  ACCEPTED = 'accepted',
  DECLINED = 'declined',
  TENTATIVELY_ACCEPTED = 'tentativelyAccepted',
  NOT_RESPONDED = 'notResponded',
}

/**
 * Event sensitivity enum
 */
export enum EventSensitivity {
  NORMAL = 'normal',
  PERSONAL = 'personal',
  PRIVATE = 'private',
  CONFIDENTIAL = 'confidential',
}

/**
 * Event show as enum
 */
export enum EventShowAs {
  FREE = 'free',
  TENTATIVE = 'tentative',
  BUSY = 'busy',
  OOF = 'oof', // Out of office
  WORKING_ELSEWHERE = 'workingElsewhere',
  UNKNOWN = 'unknown',
}

/**
 * Attendee type enum
 */
export enum AttendeeType {
  REQUIRED = 'required',
  OPTIONAL = 'optional',
  RESOURCE = 'resource',
}

/**
 * Date time with timezone DTO
 */
export class DateTimeTimeZoneDto {
  @ApiProperty()
  @IsDateString()
  dateTime: string; // ISO 8601 format

  @ApiProperty({ default: 'UTC' })
  @IsString()
  timeZone: string;
}

/**
 * Attendee DTO
 */
export class AttendeeDto {
  @ApiProperty()
  @IsEmail()
  email: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  name?: string;

  @ApiProperty({ enum: AttendeeType })
  @IsEnum(AttendeeType)
  type: AttendeeType;

  @ApiPropertyOptional({ enum: ResponseStatus })
  @IsOptional()
  @IsEnum(ResponseStatus)
  status?: ResponseStatus;
}

/**
 * Location DTO
 */
export class LocationDto {
  @ApiProperty()
  @IsString()
  displayName: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  address?: string;

  @ApiPropertyOptional()
  @IsOptional()
  coordinates?: {
    latitude: number;
    longitude: number;
  };
}

/**
 * Online meeting info DTO
 */
export class OnlineMeetingDto {
  @ApiProperty()
  joinUrl: string;

  @ApiPropertyOptional()
  conferenceId?: string;

  @ApiPropertyOptional()
  tollNumber?: string;
}

/**
 * Recurrence pattern DTO
 */
export class RecurrencePatternDto {
  @ApiProperty({ enum: ['daily', 'weekly', 'absoluteMonthly', 'relativeMonthly', 'absoluteYearly', 'relativeYearly'] })
  type: string;

  @ApiProperty()
  interval: number;

  @ApiPropertyOptional({ type: [String] })
  daysOfWeek?: string[];

  @ApiPropertyOptional()
  dayOfMonth?: number;

  @ApiPropertyOptional()
  month?: number;
}

/**
 * Recurrence range DTO
 */
export class RecurrenceRangeDto {
  @ApiProperty({ enum: ['endDate', 'noEnd', 'numbered'] })
  type: string;

  @ApiProperty()
  @IsDateString()
  startDate: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  endDate?: string;

  @ApiPropertyOptional()
  @IsOptional()
  numberOfOccurrences?: number;
}

/**
 * List events query DTO
 */
export class ListEventsQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  startDateTime?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  endDateTime?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  filter?: string;

  @ApiPropertyOptional({ default: 50 })
  @IsOptional()
  top?: number;

  @ApiPropertyOptional({ default: 0 })
  @IsOptional()
  skip?: number;
}

/**
 * Calendar event DTO
 */
export class CalendarEventDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  subject: string;

  @ApiPropertyOptional()
  body?: {
    contentType: string;
    content: string;
  };

  @ApiProperty()
  start: DateTimeTimeZoneDto;

  @ApiProperty()
  end: DateTimeTimeZoneDto;

  @ApiProperty({ type: [AttendeeDto] })
  attendees: AttendeeDto[];

  @ApiProperty({ type: LocationDto })
  location: LocationDto;

  @ApiPropertyOptional({ type: OnlineMeetingDto })
  onlineMeeting?: OnlineMeetingDto;

  @ApiProperty()
  isOrganizer: boolean;

  @ApiProperty()
  organizer: {
    email: string;
    name: string;
  };

  @ApiProperty({ enum: EventSensitivity })
  sensitivity: EventSensitivity;

  @ApiProperty({ enum: EventShowAs })
  showAs: EventShowAs;

  @ApiProperty()
  isAllDay: boolean;

  @ApiProperty()
  isCancelled: boolean;

  @ApiProperty()
  isOnlineMeeting: boolean;

  @ApiPropertyOptional()
  recurrence?: {
    pattern: RecurrencePatternDto;
    range: RecurrenceRangeDto;
  };

  @ApiProperty()
  responseStatus: ResponseStatus;

  @ApiProperty()
  createdDateTime: Date;

  @ApiProperty()
  lastModifiedDateTime: Date;

  @ApiPropertyOptional()
  webLink?: string;
}

/**
 * Create event DTO
 */
export class CreateEventDto {
  @ApiProperty()
  @IsString()
  subject: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  body?: string;

  @ApiPropertyOptional({ default: 'HTML' })
  @IsOptional()
  @IsString()
  bodyType?: 'Text' | 'HTML';

  @ApiProperty({ type: DateTimeTimeZoneDto })
  @ValidateNested()
  @Type(() => DateTimeTimeZoneDto)
  start: DateTimeTimeZoneDto;

  @ApiProperty({ type: DateTimeTimeZoneDto })
  @ValidateNested()
  @Type(() => DateTimeTimeZoneDto)
  end: DateTimeTimeZoneDto;

  @ApiPropertyOptional({ type: LocationDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => LocationDto)
  location?: LocationDto;

  @ApiPropertyOptional({ type: [AttendeeDto] })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => AttendeeDto)
  attendees?: AttendeeDto[];

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  isAllDay?: boolean;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  isOnlineMeeting?: boolean;

  @ApiPropertyOptional({ enum: EventSensitivity, default: EventSensitivity.NORMAL })
  @IsOptional()
  @IsEnum(EventSensitivity)
  sensitivity?: EventSensitivity;

  @ApiPropertyOptional({ enum: EventShowAs, default: EventShowAs.BUSY })
  @IsOptional()
  @IsEnum(EventShowAs)
  showAs?: EventShowAs;

  @ApiPropertyOptional()
  @IsOptional()
  recurrence?: {
    pattern: RecurrencePatternDto;
    range: RecurrenceRangeDto;
  };
}

/**
 * Update event DTO
 */
export class UpdateEventDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  subject?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  body?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  bodyType?: 'Text' | 'HTML';

  @ApiPropertyOptional({ type: DateTimeTimeZoneDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => DateTimeTimeZoneDto)
  start?: DateTimeTimeZoneDto;

  @ApiPropertyOptional({ type: DateTimeTimeZoneDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => DateTimeTimeZoneDto)
  end?: DateTimeTimeZoneDto;

  @ApiPropertyOptional({ type: LocationDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => LocationDto)
  location?: LocationDto;

  @ApiPropertyOptional({ type: [AttendeeDto] })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => AttendeeDto)
  attendees?: AttendeeDto[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isAllDay?: boolean;

  @ApiPropertyOptional({ enum: EventSensitivity })
  @IsOptional()
  @IsEnum(EventSensitivity)
  sensitivity?: EventSensitivity;

  @ApiPropertyOptional({ enum: EventShowAs })
  @IsOptional()
  @IsEnum(EventShowAs)
  showAs?: EventShowAs;
}

/**
 * Respond to event DTO
 */
export class RespondToEventDto {
  @ApiProperty({ enum: ResponseStatus })
  @IsEnum(ResponseStatus)
  response: ResponseStatus;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  comment?: string;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  sendResponse?: boolean;
}

/**
 * Calendar list response DTO
 */
export class CalendarListDto {
  @ApiProperty({ type: [Object] })
  calendars: Array<{
    id: string;
    name: string;
    color: string;
    isDefaultCalendar: boolean;
    canEdit: boolean;
    canShare: boolean;
    canViewPrivateItems: boolean;
    owner: {
      name: string;
      email: string;
    };
  }>;
}

/**
 * Event list response DTO
 */
export class EventListResponseDto {
  @ApiProperty({ type: [CalendarEventDto] })
  events: CalendarEventDto[];

  @ApiProperty()
  totalCount: number;

  @ApiPropertyOptional()
  nextLink?: string;
}
