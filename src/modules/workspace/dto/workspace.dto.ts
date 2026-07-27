import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';

import type { WorkspaceMemberStatus, WorkspaceRole } from './workspace-member.dto';

export class CreateWorkspaceDto {
  @ApiProperty({ description: 'Workspace name' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  name: string;

  @ApiProperty({ required: false, description: 'Company type' })
  @IsOptional()
  @IsString()
  companyType?: string;

  @ApiProperty({ required: false, description: 'Team size' })
  @IsOptional()
  @IsString()
  teamSize?: string;
}

/** One workspace the caller belongs to. */
export class WorkspaceListItemDto {
  @ApiProperty({ description: 'Workspace (tenant) UUID' })
  id: string;

  @ApiProperty({ description: 'Workspace name' })
  name: string;

  // tenants carry no icon column yet; always null until one is added.
  @ApiProperty({ description: 'Workspace icon', nullable: true })
  icon: string | null;

  @ApiProperty({ description: "The caller's role in this workspace" })
  role: WorkspaceRole;

  @ApiProperty({ description: 'Membership status' })
  status: WorkspaceMemberStatus;
}
