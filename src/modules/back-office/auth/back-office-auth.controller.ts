import { Body, Controller, Get, HttpCode, HttpStatus, Post, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';

import { CurrentBackofficeUser, Public, SkipTenantGuard } from '../../../common/decorators';
import { BackofficeAuthGuard } from '../../../common/guards/backoffice-auth.guard';
import type { BackofficeUserContext } from '../backoffice-request.interface';
import { BackOfficeAuditService } from '../audit/back-office-audit.service';
import { BackOfficeAuthService } from './back-office-auth.service';
import {
  BackOfficeChangePasswordDto,
  BackOfficeLoginDto,
  BackOfficeProfileDto,
  BackOfficeRefreshDto,
  BackOfficeSessionResponseDto,
} from './dto/back-office-auth.dto';

/**
 * `GET /back-office/auth/me` response shape: `BackOfficeProfileDto` plus
 * `mustChangePassword`, matching `BackOfficeAuthService.getProfile`'s return type
 * (`BackOfficeProfileDto & { mustChangePassword: boolean }`). Declared locally rather
 * than in `dto/back-office-auth.dto.ts` — that file is owned by a different task and
 * this task only touches the controller + module.
 */
class BackOfficeMeResponseDto extends BackOfficeProfileDto {
  @ApiProperty({ description: 'Whether the staff member must change their password before continuing' })
  mustChangePassword: boolean;
}

/**
 * Back-office staff authentication (EPIC-06, STORY-037): login, refresh, logout,
 * profile, and password rotation for the separate `backoffice_users` identity. See
 * ADR-001 for why this never touches `AuthModule`/customer JWTs, and
 * `BackOfficeAuthService`'s class doc for why login failures are indistinguishable.
 *
 * `@Public()` + `@SkipTenantGuard()` are at class level (same reason as
 * `BackOfficeBillingController`: every route here is outside the customer JWT/tenant
 * model regardless of what else guards it). Unlike that controller, though,
 * `BackofficeAuthGuard` is applied **per route**, not at class level: `login` and
 * `refresh` must be reachable with no token at all — that is the entire point of a
 * login endpoint — so a class-level guard would either 401 those two routes or require
 * excluding them, which is easier to get wrong by omission than simply not guarding
 * the class and guarding `logout`/`me`/`change-password` explicitly instead.
 * `BackofficePermissionsGuard` is never applied here: no auth route declares a
 * `@RequirePermission()`, being authenticated is the whole requirement.
 */
@ApiTags('Back-office auth')
@Public()
@SkipTenantGuard()
@Controller('back-office/auth')
export class BackOfficeAuthController {
  constructor(private readonly authService: BackOfficeAuthService) {}

  @Post('login')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Staff login',
    description:
      'Authenticates a back-office staff member. Unknown email, an inactive account, a ' +
      'soft-deleted account, and a wrong password all return the identical 401 below, so a ' +
      'caller cannot distinguish "no such account" from "wrong password".',
  })
  @ApiResponse({ status: 200, description: 'Login succeeded', type: BackOfficeSessionResponseDto })
  @ApiResponse({ status: 401, description: 'Invalid email or password' })
  @ApiResponse({
    status: 429,
    description: 'Account locked or per-IP throttle tripped — too many failed login attempts',
  })
  @ApiResponse({ status: 503, description: 'Back-office authentication is not configured' })
  async login(@Body() dto: BackOfficeLoginDto, @Req() req: Request): Promise<BackOfficeSessionResponseDto> {
    const { ip, userAgent } = BackOfficeAuditService.extractRequestMetadata(req);
    return this.authService.login(dto, ip, userAgent);
  }

  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Refresh a back-office session',
    description: 'Exchanges a valid back-office refresh token for a new access/refresh token pair.',
  })
  @ApiResponse({ status: 200, description: 'Session refreshed', type: BackOfficeSessionResponseDto })
  @ApiResponse({ status: 401, description: 'Invalid, expired, or wrong-secret refresh token' })
  @ApiResponse({ status: 503, description: 'Back-office authentication is not configured' })
  async refresh(@Body() dto: BackOfficeRefreshDto): Promise<BackOfficeSessionResponseDto> {
    return this.authService.refresh(dto);
  }

  @Post('logout')
  @UseGuards(BackofficeAuthGuard)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Staff logout',
    description:
      'Tokens are stateless, so this only writes an audit line — revocation between now and ' +
      "token expiry is enforced by is_active/deleted_at on the staff member's next request.",
  })
  @ApiResponse({ status: 204, description: 'Logout recorded' })
  @ApiResponse({ status: 401, description: 'Missing, invalid, or non-back-office token' })
  @ApiResponse({ status: 403, description: 'Token valid but the account is inactive or gone' })
  @ApiResponse({ status: 503, description: 'Back-office authentication is not configured' })
  async logout(@CurrentBackofficeUser() staff: BackofficeUserContext, @Req() req: Request): Promise<void> {
    const { ip, userAgent } = BackOfficeAuditService.extractRequestMetadata(req);
    await this.authService.logout(staff, ip, userAgent);
  }

  @Get('me')
  @UseGuards(BackofficeAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Current staff profile',
    description:
      'The authenticated staff member, their resolved permissions, and whether they must ' +
      'change their password before continuing.',
  })
  @ApiResponse({ status: 200, description: 'Staff profile', type: BackOfficeMeResponseDto })
  @ApiResponse({ status: 401, description: 'Missing, invalid, or non-back-office token' })
  @ApiResponse({ status: 403, description: 'Token valid but the account is inactive or gone' })
  @ApiResponse({ status: 503, description: 'Back-office authentication is not configured' })
  getMe(@CurrentBackofficeUser() staff: BackofficeUserContext): BackOfficeMeResponseDto {
    return this.authService.getProfile(staff);
  }

  @Post('change-password')
  @UseGuards(BackofficeAuthGuard)
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Change own password',
    description:
      "Rotates the caller's own password. Works even when mustChangePassword is set — the " +
      'guard does not enforce that flag, this route is how the client satisfies it.',
  })
  @ApiResponse({ status: 200, description: 'Password changed' })
  @ApiResponse({ status: 400, description: 'New password fails policy, or matches the current password' })
  @ApiResponse({ status: 401, description: 'Missing/invalid token, or current password is incorrect' })
  @ApiResponse({ status: 403, description: 'Token valid but the account is inactive or gone' })
  @ApiResponse({ status: 503, description: 'Back-office authentication is not configured' })
  async changePassword(
    @CurrentBackofficeUser() staff: BackofficeUserContext,
    @Body() dto: BackOfficeChangePasswordDto,
    @Req() req: Request,
  ): Promise<void> {
    const { ip, userAgent } = BackOfficeAuditService.extractRequestMetadata(req);
    await this.authService.changePassword(staff, dto, ip, userAgent);
  }
}
