import {
  Controller,
  Post,
  Get,
  Query,
  Body,
  Param,
  Res,
  HttpCode,
  HttpStatus,
  NotFoundException,
} from '@nestjs/common';
import type { Response } from 'express';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth, ApiQuery } from '@nestjs/swagger';
import { AuthService } from './auth.service';
import { Public, CurrentUser, SkipTenantGuard } from '../../common/decorators';
import type { UserPayload } from './dto/auth.dto';
import {
  AuthResponseDto,
  AuthCallbackQueryDto,
  LoginSuccessResponseDto,
  TokensResponseDto,
  RefreshTokenDto,
  UserProfileDto,
} from './dto/auth.dto';

/**
 * Authentication Controller
 * Handles Microsoft OAuth2 authentication flow
 */
@ApiTags('Authentication')
@Controller('auth')
export class AuthController {
  constructor(private readonly service: AuthService) {}

  /**
   * Initiate Microsoft OAuth2 authentication (unified)
   */
  @Public()
  @Post('authenticate')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Initiate Microsoft OAuth2 authentication',
    description: 'Unified endpoint for both signup and login. Returns Microsoft authorization URL.',
  })
  @ApiQuery({
    name: 'action',
    required: false,
    enum: ['signup', 'login'],
    description: 'Authentication action type (defaults to login)',
    example: 'login',
  })
  @ApiQuery({
    name: 'redirectTo',
    required: false,
    description: 'URL path to redirect to after successful authentication (optional, e.g. `/tasks/etl-123`)',
    example: '/tasks/etl-123',
  })
  @ApiResponse({
    status: 200,
    description: 'Authorization URL generated successfully',
    type: AuthResponseDto,
  })
  async authenticate(
    @Query('action') action: 'signup' | 'login' = 'login',
    @Query('redirectTo') redirectTo?: string,
  ): Promise<AuthResponseDto> {
    return this.service.initiateAuth(action, undefined, redirectTo);
  }

  /**
   * Handle OAuth2 callback from Microsoft
   */
  @Public()
  @Get('callback')
  @ApiOperation({
    summary: 'Handle Microsoft OAuth2 callback',
    description: 'Processes the authorization code and returns JWT tokens',
  })
  @ApiQuery({ name: 'code', description: 'Authorization code from Microsoft' })
  @ApiQuery({ name: 'state', description: 'State parameter for CSRF protection' })
  @ApiResponse({
    status: 200,
    description: 'Authentication successful',
    type: LoginSuccessResponseDto,
  })
  @ApiResponse({
    status: 401,
    description: 'Authentication failed',
  })
  async callback(@Query() query: AuthCallbackQueryDto): Promise<LoginSuccessResponseDto> {
    const { code, state, error, error_description } = query;

    if (error) {
      throw new Error(`Authentication failed: ${error_description || error}`);
    }

    return this.service.handleCallback(code, state);
  }

  /**
   * Get current user profile
   * Requires authentication (protected by global JwtAuthGuard)
   */
  @Get('me')
  @SkipTenantGuard()
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Get current user profile',
    description: 'Returns the authenticated user profile and tenant information when available',
  })
  @ApiResponse({
    status: 200,
    description: 'User profile retrieved successfully',
    type: UserProfileDto,
  })
  @ApiResponse({
    status: 401,
    description: 'Authentication required',
  })
  async getProfile(@CurrentUser() user: UserPayload): Promise<UserProfileDto> {
    return this.service.getUserProfile(user.id);
  }

  /**
   * Refresh JWT tokens
   */
  @Public()
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Refresh JWT tokens',
    description: 'Generate new access and refresh tokens using a valid refresh token',
  })
  @ApiResponse({
    status: 200,
    description: 'Tokens refreshed successfully',
    type: TokensResponseDto,
  })
  @ApiResponse({
    status: 401,
    description: 'Invalid refresh token',
  })
  async refreshTokens(@Body() refreshTokenDto: RefreshTokenDto): Promise<TokensResponseDto> {
    return this.service.refreshTokens(refreshTokenDto.refreshToken);
  }

  /**
   * Get user avatar image
   * Publicly accessible — serves the stored avatar for a given user.
   */
  @Public()
  @Get('avatar/:userId')
  @ApiOperation({
    summary: 'Get user avatar image',
    description: 'Publicly accessible endpoint that serves the stored avatar for a given user',
  })
  @ApiResponse({ status: 200, description: 'Avatar image streamed successfully' })
  @ApiResponse({ status: 404, description: 'Avatar not found' })
  async getAvatar(@Param('userId') userId: string, @Res() res: Response): Promise<void> {
    const stream = await this.service.getStoredAvatar(userId);

    if (!stream) {
      throw new NotFoundException('Avatar not found');
    }

    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    stream.pipe(res);
  }

  /**
   * Logout (client-side token invalidation)
   * Requires authentication (protected by global JwtAuthGuard)
   */
  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Logout user',
    description: 'Logout endpoint - tokens should be cleared client-side',
  })
  @ApiResponse({
    status: 204,
    description: 'Logout successful',
  })
  logout(): void {
    // JWT tokens are stateless, so logout is handled client-side
    // by removing tokens from storage. In future, we could implement
    // a token blacklist if needed.
  }
}
