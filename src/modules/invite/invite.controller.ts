import {
  Controller,
  Get,
  Post,
  Delete,
  Body,
  Param,
  UseGuards,
  HttpCode,
  HttpStatus,
  BadRequestException,
  NotFoundException,
  ForbiddenException,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth, ApiParam } from '@nestjs/swagger';
import { InviteService } from './invite.service';
import { CreateInviteDto, InviteResponseDto, InviteStatusResponseDto } from './dto/invite.dto';
import { CurrentTenant, CurrentUser, Roles } from '../../common/decorators';
import type { JwtPayload } from '../../common/decorators';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Public } from '../../common/decorators';
import { AuthService } from '../auth/auth.service';
import { AuthResponseDto } from '../auth/dto/auth.dto';
import { WorkspaceMemberService } from '../workspace/workspace-member.service';

/**
 * Invite Controller
 * Handles invitation management
 *
 * Note: Protected by global JwtAuthGuard and TenantGuard.
 * Invite acceptance endpoint uses @Public() as it's accessed via public token link.
 */
@ApiTags('Invites')
@ApiBearerAuth()
@Controller('invites')
export class InviteController {
  constructor(
    private readonly service: InviteService,
    private readonly authService: AuthService,
    private readonly workspaceMemberService: WorkspaceMemberService,
  ) {}

  /**
   * Create invite
   * Requires admin or owner role
   */
  @Post()
  @UseGuards(RolesGuard)
  @Roles('admin', 'owner', 'manager')
  @ApiOperation({
    summary: 'Create invite',
    description: 'Invite a member (admin/owner) or a guest (admin/owner/manager)',
  })
  @ApiResponse({ status: 201, description: 'Invite created successfully', type: InviteResponseDto })
  @ApiResponse({ status: 409, description: 'Active invitation already exists' })
  async create(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: JwtPayload,
    @Body() createDto: CreateInviteDto,
  ): Promise<InviteResponseDto> {
    // Managers may invite guests (a project-scoped, read-only role) but not full
    // members; member invites remain admin/owner only.
    if (createDto.role !== 'guest') {
      const actorRole = await this.workspaceMemberService.getRole(user.id, tenantId);
      if (actorRole !== 'admin' && actorRole !== 'owner') {
        throw new ForbiddenException('Only admins and owners can invite members');
      }
    }

    const invite = await this.service.create(tenantId, user.id, createDto);
    return this.service.transformToDto(invite);
  }

  /**
   * List all invites
   */
  @Get()
  @UseGuards(RolesGuard)
  @Roles('admin', 'owner')
  @ApiOperation({ summary: 'List all invites', description: 'Get all invitations for the tenant (admin/owner)' })
  @ApiResponse({ status: 200, description: 'Invites retrieved successfully', type: [InviteResponseDto] })
  async findAll(@CurrentTenant() tenantId: string): Promise<InviteResponseDto[]> {
    const invites = await this.service.findAll(tenantId);
    return this.service.transformManyToDtos(invites);
  }

  /**
   * List pending invites
   */
  @Get('pending')
  @UseGuards(RolesGuard)
  @Roles('admin', 'owner')
  @ApiOperation({
    summary: 'List pending invites',
    description: 'Get pending invitations for the tenant (admin/owner)',
  })
  @ApiResponse({ status: 200, description: 'Pending invites retrieved successfully', type: [InviteResponseDto] })
  async findPending(@CurrentTenant() tenantId: string): Promise<InviteResponseDto[]> {
    const invites = await this.service.findPending(tenantId);
    return this.service.transformManyToDtos(invites);
  }

  /**
   * Get invitation status (public endpoint)
   */
  @Public()
  @Get(':token/status')
  @ApiOperation({
    summary: 'Get invitation status',
    description: 'Check invitation validity and details (public endpoint)',
  })
  @ApiParam({ name: 'token', description: 'Invitation token' })
  @ApiResponse({ status: 200, description: 'Invitation status retrieved', type: InviteStatusResponseDto })
  @ApiResponse({ status: 404, description: 'Invitation not found' })
  async getStatus(@Param('token') token: string): Promise<InviteStatusResponseDto> {
    return this.service.getInviteStatus(token);
  }

  /**
   * Accept invitation (public endpoint)
   * Returns Microsoft OAuth URL for authentication
   */
  @Public()
  @Post(':token/accept')
  @ApiOperation({
    summary: 'Accept invitation',
    description: 'Initiate invitation acceptance by returning OAuth URL (public endpoint)',
  })
  @ApiParam({ name: 'token', description: 'Invitation token' })
  @ApiResponse({ status: 200, description: 'OAuth URL returned', type: AuthResponseDto })
  @ApiResponse({ status: 400, description: 'Invalid or expired invitation' })
  @ApiResponse({ status: 404, description: 'Invitation not found' })
  async acceptInvite(@Param('token') token: string): Promise<AuthResponseDto> {
    // Get and validate invitation
    const inviteStatus = await this.service.getInviteStatus(token);

    if (!inviteStatus.isValid) {
      throw new BadRequestException(inviteStatus.message || 'Invitation is not valid');
    }

    // Get full invitation details
    const invite = await this.service.findByToken(token);

    if (!invite) {
      throw new NotFoundException('Invitation not found');
    }

    // Initiate Microsoft OAuth with invitation metadata
    return this.authService.initiateAuth('invitation', {
      inviteToken: token,
      tenantId: invite.tenantId,
      tenantRole: invite.tenantRole,
      teamId: invite.teamId,
      teamRole: invite.teamRole,
    });
  }

  /**
   * Resend invitation email
   * Requires admin, owner role, or being the original inviter
   */
  @Post(':id/resend')
  @ApiOperation({
    summary: 'Resend invitation email',
    description:
      'Resend the invitation email. Rate limited to once per 5 minutes. Only admin, owner, or the inviter can resend. Works for pending and expired invitations.',
  })
  @ApiParam({ name: 'id', description: 'Invitation UUID' })
  @ApiResponse({ status: 200, description: 'Invitation email resent successfully', type: InviteResponseDto })
  @ApiResponse({ status: 400, description: 'Cannot resend (rate limited, wrong status, etc.)' })
  @ApiResponse({ status: 403, description: 'Not authorized to resend this invitation' })
  @ApiResponse({ status: 404, description: 'Invitation not found' })
  async resendInvite(
    @Param('id') inviteId: string,
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: JwtPayload,
  ): Promise<InviteResponseDto> {
    // Get the invitation to check permissions
    const rawInvitations = await this.service.findAll(tenantId);
    const rawInvitation = rawInvitations.find((inv) => inv.id === inviteId);

    if (!rawInvitation) {
      throw new NotFoundException('Invitation not found');
    }

    // Check if user is admin, owner (resolved from the active workspace, not the legacy JWT role),
    // or the inviter
    const role = await this.workspaceMemberService.getRole(user.id, tenantId);
    const isAdminOrOwner = role === 'admin' || role === 'owner';
    const isInviter = rawInvitation.inviterId === user.id;

    if (!isAdminOrOwner && !isInviter) {
      throw new ForbiddenException('You do not have permission to resend this invitation');
    }

    const invite = await this.service.resendInvitationEmail(inviteId, tenantId);
    return this.service.transformToDto(invite);
  }

  /**
   * Cancel invitation (update status to cancelled)
   * Requires admin or owner role
   */
  @Post(':id/cancel')
  @UseGuards(RolesGuard)
  @Roles('admin', 'owner')
  @ApiOperation({
    summary: 'Cancel invitation',
    description: 'Cancel a pending invitation by updating status to cancelled (requires admin/owner)',
  })
  @ApiParam({ name: 'id', description: 'Invitation UUID' })
  @ApiResponse({ status: 200, description: 'Invitation cancelled successfully' })
  @ApiResponse({ status: 400, description: 'Cannot cancel non-pending invitation' })
  @ApiResponse({ status: 404, description: 'Invitation not found' })
  async cancelInvite(@Param('id') id: string, @CurrentTenant() tenantId: string): Promise<{ message: string }> {
    await this.service.cancelInvitation(id, tenantId);
    return { message: 'Invitation cancelled successfully' };
  }

  /**
   * Soft delete invite
   * Requires admin or owner role
   */
  @Delete(':id')
  @UseGuards(RolesGuard)
  @Roles('admin', 'owner')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Soft delete invitation',
    description: 'Soft delete an invitation (sets deletedAt timestamp only, requires admin/owner)',
  })
  @ApiParam({ name: 'id', description: 'Invite UUID' })
  @ApiResponse({ status: 204, description: 'Invite soft deleted successfully' })
  @ApiResponse({ status: 404, description: 'Invitation not found' })
  async delete(@Param('id') inviteId: string, @CurrentTenant() tenantId: string): Promise<void> {
    await this.service.softDelete(inviteId, tenantId);
  }
}
