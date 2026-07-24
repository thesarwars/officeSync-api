import { ApiProperty } from '@nestjs/swagger';
import { IsEmail, IsNotEmpty, IsString } from 'class-validator';

/**
 * Request a guest magic-link (EPIC-02, STORY-014).
 * Always answered with 200 regardless of whether the email maps to a guest,
 * so it cannot be used to enumerate accounts.
 */
export class RequestGuestLinkDto {
  @ApiProperty({ description: 'Email the magic link is sent to', example: 'guest@example.com' })
  @IsEmail()
  email: string;
}

/** Verify a guest magic-link token and receive a session. */
export class VerifyGuestTokenDto {
  @ApiProperty({ description: 'The raw token from the magic link' })
  @IsString()
  @IsNotEmpty()
  token: string;
}
