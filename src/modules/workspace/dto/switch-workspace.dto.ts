import { ApiProperty } from '@nestjs/swagger';
import { IsUUID } from 'class-validator';

import type { WorkspaceRole } from './workspace-member.dto';

export class SwitchWorkspaceDto {
  @ApiProperty({ description: 'The workspace (tenant) UUID to switch to' })
  @IsUUID()
  workspaceId: string;
}

/** The workspace now baked into the re-issued token. */
export class ActiveWorkspaceDto {
  @ApiProperty({ description: 'Active workspace (tenant) UUID' })
  tenantId: string;

  @ApiProperty({ description: "The caller's role in the active workspace" })
  role: WorkspaceRole;
}

export class SwitchWorkspaceResponseDto {
  @ApiProperty({ description: 'JWT access token scoped to the target workspace' })
  accessToken: string;

  @ApiProperty({ description: 'JWT refresh token' })
  refreshToken: string;

  @ApiProperty({ description: 'Access token lifetime in seconds' })
  expiresIn: number;

  @ApiProperty({ type: ActiveWorkspaceDto })
  activeWorkspace: ActiveWorkspaceDto;
}
