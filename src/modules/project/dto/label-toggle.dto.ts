import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/**
 * Nested DTO for label in label toggle response
 */
export class LabelDto {
  @ApiProperty({ description: 'Label UUID' })
  id: string;

  @ApiProperty({ description: 'Label name' })
  name: string;

  @ApiPropertyOptional({ description: 'Label icon' })
  icon?: string | null;

  @ApiProperty({ description: 'Label color' })
  color: string;
}

/**
 * Nested DTO for user in label toggle response
 */
export class LabelToggleUserDto {
  @ApiProperty({ description: 'User UUID' })
  id: string;

  @ApiProperty({ description: 'User display name' })
  displayName: string;

  @ApiProperty({ description: 'User email' })
  email: string;

  @ApiPropertyOptional({ description: 'User avatar URL' })
  avatarUrl?: string | null;
}

/**
 * Response DTO for project label with active status
 */
export class ProjectLabelToggleResponseDto {
  @ApiProperty({ description: 'Toggle record UUID' })
  id: string;

  @ApiProperty({ description: 'Project UUID' })
  projectId: string;

  @ApiProperty({ description: 'Label object', type: LabelDto })
  label: LabelDto;

  @ApiProperty({ description: 'Whether label is currently active' })
  isActive: boolean;

  @ApiProperty({ description: 'When label was activated' })
  activeFrom: string;

  @ApiPropertyOptional({ description: 'When label was deactivated (null if currently active)' })
  activeTo?: string | null;

  @ApiProperty({ description: 'User who activated the label', type: LabelToggleUserDto })
  activatedBy: LabelToggleUserDto;

  @ApiPropertyOptional({
    description: 'User who deactivated the label (null if currently active)',
    type: LabelToggleUserDto,
  })
  deactivatedBy?: LabelToggleUserDto | null;

  @ApiProperty({ description: 'Record creation timestamp' })
  createdAt: string;

  @ApiProperty({ description: 'Record last update timestamp' })
  updatedAt: string;
}
