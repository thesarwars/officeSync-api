import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString } from 'class-validator';

/**
 * Authentication response DTO (unified for signup and login)
 */
export class AuthResponseDto {
  @ApiProperty({
    description: 'Microsoft OAuth2 authorization URL',
    example: 'https://login.microsoftonline.com/...',
  })
  authUrl: string;

  @ApiProperty({
    description: 'State parameter for CSRF protection',
  })
  state: string;

  @ApiProperty({
    description: 'Authentication action type',
    enum: ['signup', 'login', 'invitation'],
    example: 'login',
  })
  action: 'signup' | 'login' | 'invitation';
}

/**
 * Login response DTO (backward compatibility)
 * @deprecated Use AuthResponseDto instead
 */
export class LoginResponseDto extends AuthResponseDto {}

/**
 * Authentication callback query parameters
 */
export class AuthCallbackQueryDto {
  @ApiProperty({ description: 'Authorization code from Microsoft' })
  @IsString()
  code: string;

  @ApiProperty({ description: 'State parameter for validation' })
  @IsString()
  state: string;

  @ApiPropertyOptional({ description: 'Error code if authentication failed' })
  @IsOptional()
  @IsString()
  error?: string;

  @ApiPropertyOptional({ description: 'Error description' })
  @IsOptional()
  @IsString()
  error_description?: string;
}

/**
 * User payload for JWT tokens
 */
export interface UserPayload {
  id: string;
  tenantId: string | null;
  email: string;
  displayName: string;
  role: string;
  // Nullable since users.ms_user_id was relaxed for email-authenticated guests (EPIC-01/02);
  // Microsoft-authenticated users always carry one.
  msUserId: string | null;
}

/**
 * JWT tokens response
 */
export class TokensResponseDto {
  @ApiProperty({ description: 'JWT access token' })
  accessToken: string;

  @ApiProperty({ description: 'JWT refresh token' })
  refreshToken: string;

  @ApiProperty({ description: 'Token expiration time in seconds' })
  expiresIn: number;
}

/**
 * User profile DTO
 */
export class UserProfileDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  email: string;

  @ApiProperty()
  displayName: string;

  @ApiProperty()
  avatarUrl: string | null;

  @ApiProperty({ enum: ['owner', 'admin', 'manager', 'member'] })
  role: string;

  @ApiProperty({ nullable: true })
  tenantId: string | null;

  @ApiProperty({ nullable: true })
  tenant: {
    id: string;
    name: string;
    status: string;
  } | null;

  @ApiProperty()
  lastSeenAt: Date | null;

  @ApiProperty()
  createdAt: Date;
}

/**
 * Login success response DTO
 */
export class LoginSuccessResponseDto extends TokensResponseDto {
  @ApiProperty({ description: 'User information' })
  user: UserProfileDto;

  @ApiProperty({
    description: 'Whether user needs to complete onboarding',
    example: false,
  })
  needsOnboarding: boolean;

  @ApiProperty({
    description: 'Whether this is a newly created user',
    example: false,
  })
  isNewUser: boolean;

  @ApiProperty({
    description: 'Next page url to redirect after login',
    example: '/onboarding/step-1',
  })
  nextPageUrl: string;

  @ApiProperty({
    description: 'Original authentication action',
    enum: ['signup', 'login', 'invitation'],
    example: 'login',
  })
  action: 'signup' | 'login' | 'invitation';
}

/**
 * Refresh token request DTO
 */
export class RefreshTokenDto {
  @ApiProperty({ description: 'Refresh token' })
  @IsString()
  refreshToken: string;
}

/**
 * Microsoft user profile from Graph API
 */
export interface MicrosoftUserProfile {
  id: string;
  displayName: string;
  mail: string | null;
  userPrincipalName: string;
  givenName?: string;
  surname?: string;
  jobTitle?: string;
  mobilePhone?: string;
  businessPhones?: string[];
  officeLocation?: string;
  otherMails?: string[]; // Contains real email for personal accounts
}
