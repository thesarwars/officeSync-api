import { ApiProperty } from '@nestjs/swagger';

/** A project a guest has been granted read access to. */
export class GuestProjectGrantDto {
  @ApiProperty()
  projectId: string;

  @ApiProperty()
  projectName: string;

  @ApiProperty()
  grantedAt: Date;
}

/** A guest in the workspace, with the projects they can see. */
export class GuestListItemDto {
  @ApiProperty()
  userId: string;

  @ApiProperty()
  email: string;

  @ApiProperty()
  displayName: string;

  @ApiProperty({ type: [GuestProjectGrantDto] })
  projects: GuestProjectGrantDto[];
}
