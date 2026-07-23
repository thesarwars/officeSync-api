import type { WorkspaceMember } from '../schema/workspace-member.schema';

/**
 * Role/status literal unions, sourced from the schema so they can never drift
 * from the DB enums.
 */
export type WorkspaceRole = WorkspaceMember['role'];
export type WorkspaceMemberStatus = WorkspaceMember['status'];

/** One row of "my workspaces" — the workspace plus this user's role in it. */
export interface WorkspaceMembershipDto {
  tenantId: string;
  name: string;
  role: WorkspaceRole;
  status: WorkspaceMemberStatus;
}
