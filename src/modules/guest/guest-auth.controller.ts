import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse } from '@nestjs/swagger';

import { Public } from '../../common/decorators';
import { LoginSuccessResponseDto } from '../auth/dto/auth.dto';
import { GuestAuthService } from './guest-auth.service';
import { RequestGuestLinkDto, VerifyGuestTokenDto } from './dto/guest-auth.dto';

/**
 * Guest passwordless auth (EPIC-02, STORY-014).
 *
 * Both routes are @Public() — like the MSAL auth endpoints — so JwtAuthGuard,
 * TenantGuard and GuestScopeGuard all short-circuit. The MSAL flow is untouched.
 */
@ApiTags('Authentication')
@Controller('auth/guest')
export class GuestAuthController {
  constructor(private readonly guestAuthService: GuestAuthService) {}

  @Post('request-link')
  @Public()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Request a guest magic link',
    description: 'Emails a single-use sign-in link if the address belongs to an active guest. Always returns 200.',
  })
  @ApiResponse({ status: 200, description: 'Accepted (no indication of whether the email exists)' })
  async requestLink(@Body() dto: RequestGuestLinkDto): Promise<{ message: string }> {
    await this.guestAuthService.requestLink(dto.email);
    return { message: 'If an account exists for that email, a sign-in link has been sent.' };
  }

  @Post('verify')
  @Public()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Verify a guest magic link',
    description: 'Consumes the token and issues a session scoped to the guest workspace.',
  })
  @ApiResponse({ status: 200, description: 'Signed in', type: LoginSuccessResponseDto })
  @ApiResponse({ status: 401, description: 'Invalid, expired, or already-used link' })
  async verify(@Body() dto: VerifyGuestTokenDto): Promise<LoginSuccessResponseDto> {
    return this.guestAuthService.verify(dto.token);
  }
}
