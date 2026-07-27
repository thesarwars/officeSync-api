import './setup/env';

import request from 'supertest';
import { decode } from 'jsonwebtoken';
import { and, eq } from 'drizzle-orm';

import { AuthService } from '../../src/modules/auth/auth.service';
import { InviteService } from '../../src/modules/invite/invite.service';
import { WorkspaceMemberService } from '../../src/modules/workspace/workspace-member.service';
import { UserRole } from '../../src/modules/user/dto/user.dto';
import { users, workspaceMembers, type WorkspaceMember } from '../../src/schema';
import { createTenant, createUser } from './setup/factories';
import {
  accessTokenFor,
  createTestApp,
  errorBody,
  truncateAll,
  type TestContext,
  type TestUserPayload,
} from './setup/test-app';

/**
 * STORY-011 — accepting an invite creates a workspace_members row (multi-workspace
 * aware), and non-owners can leave a workspace while owners cannot.
 */
describe('STORY-011 workspace invite accept + leave', () => {
  let ctx: TestContext;
  let service: WorkspaceMemberService;

  beforeAll(async () => {
    ctx = await createTestApp();
    service = ctx.app.get(WorkspaceMemberService);
  });

  afterAll(async () => {
    await ctx?.close();
  });

  beforeEach(async () => {
    await truncateAll(ctx.db);
  });

  async function membership(tenantId: string, userId: string, role: WorkspaceMember['role']) {
    await ctx.db.insert(workspaceMembers).values({ tenantId, userId, role, status: 'active', joinedAt: new Date() });
  }

  function bearer(
    user: { id: string; email: string; displayName: string; msUserId: string | null },
    tenantId: string,
    role: string,
  ) {
    const payload: TestUserPayload = {
      id: user.id,
      tenantId,
      email: user.email,
      displayName: user.displayName,
      role,
      msUserId: user.msUserId,
    };
    return `Bearer ${accessTokenFor(payload)}`;
  }

  // Drives handleInvitationCallback directly — reaching it over HTTP needs a real Microsoft code.
  type InvitationCallback = (a: unknown, b: unknown, c: unknown, d: string) => Promise<unknown>;
  function acceptInvitation(args: {
    tenantId: string;
    inviteToken?: string;
    msUserId: string;
    email: string;
    // The identity Microsoft returns, when it must differ from the invited address.
    msEmail?: string;
  }) {
    const target = ctx.app.get<AuthService, { handleInvitationCallback: InvitationCallback }>(AuthService);
    const msEmail = args.msEmail ?? args.email;
    return target.handleInvitationCallback(
      { id: args.msUserId, displayName: 'Invited Person', mail: msEmail, userPrincipalName: msEmail },
      { accessToken: 'test-access-token', account: null, scopes: [] },
      {
        action: 'invitation',
        token: 'state-token',
        timestamp: Date.now(),
        metadata: {
          tenantId: args.tenantId,
          tenantRole: 'member',
          teamId: null,
          teamRole: null,
          inviteToken: args.inviteToken,
        },
      },
      'serialized-cache',
    );
  }

  describe('invite acceptance', () => {
    it('creates an active workspace membership and lands the invitee in that workspace', async () => {
      const b = await createTenant(ctx.db);
      const inviter = await createUser(ctx.db, b.id);
      const invitee = await createUser(ctx.db, null, { role: 'member' });
      const invite = await ctx.app
        .get(InviteService)
        .create(b.id, inviter.id, { email: invitee.email, tenantRole: UserRole.MEMBER });

      await acceptInvitation({
        tenantId: b.id,
        inviteToken: invite.token,
        msUserId: invitee.msUserId!,
        email: invitee.email,
      });

      const membershipRow = await service.getMembership(invitee.id, b.id);
      expect(membershipRow).toMatchObject({ role: 'member', status: 'active' });

      const [row] = await ctx.db.select().from(users).where(eq(users.id, invitee.id));
      expect(row.lastActiveWorkspaceId).toBe(b.id);
    });

    it('does not create a duplicate membership on a second accept', async () => {
      const b = await createTenant(ctx.db);
      const inviter = await createUser(ctx.db, b.id);
      const invitee = await createUser(ctx.db, null, { role: 'member' });
      const invite = await ctx.app
        .get(InviteService)
        .create(b.id, inviter.id, { email: invitee.email, tenantRole: UserRole.MEMBER });

      await acceptInvitation({
        tenantId: b.id,
        inviteToken: invite.token,
        msUserId: invitee.msUserId!,
        email: invitee.email,
      });
      await expect(
        acceptInvitation({
          tenantId: b.id,
          inviteToken: invite.token,
          msUserId: invitee.msUserId!,
          email: invitee.email,
        }),
      ).rejects.toThrow();

      const rows = await ctx.db
        .select()
        .from(workspaceMembers)
        .where(and(eq(workspaceMembers.tenantId, b.id), eq(workspaceMembers.userId, invitee.id)));
      expect(rows).toHaveLength(1);
    });

    it('rejects an invite opened by a different Microsoft identity than it was addressed to', async () => {
      const b = await createTenant(ctx.db);
      const inviter = await createUser(ctx.db, b.id);
      // The invite is addressed to invitee.email, but an attacker opens it while
      // signed into their own Microsoft account.
      const invitee = await createUser(ctx.db, null, { role: 'member' });
      const attacker = await createUser(ctx.db, null, { role: 'member' });
      const invite = await ctx.app
        .get(InviteService)
        .create(b.id, inviter.id, { email: invitee.email, tenantRole: UserRole.MEMBER });

      await expect(
        acceptInvitation({
          tenantId: b.id,
          inviteToken: invite.token,
          msUserId: attacker.msUserId!,
          email: invitee.email,
          msEmail: attacker.email,
        }),
      ).rejects.toThrow('different email address');

      // No membership was granted to anyone.
      expect(await service.getRole(attacker.id, b.id)).toBeNull();
    });

    it('scopes the post-accept token and profile to the joined workspace, not the invitee’s existing one', async () => {
      const a = await createTenant(ctx.db); // invitee already owns this
      const b = await createTenant(ctx.db); // invited here
      const inviter = await createUser(ctx.db, b.id);
      const invitee = await createUser(ctx.db, a.id, { role: 'owner' });
      await membership(a.id, invitee.id, 'owner');
      await ctx.db.update(users).set({ lastActiveWorkspaceId: a.id }).where(eq(users.id, invitee.id));
      const invite = await ctx.app
        .get(InviteService)
        .create(b.id, inviter.id, { email: invitee.email, tenantRole: UserRole.MEMBER });

      const result = (await acceptInvitation({
        tenantId: b.id,
        inviteToken: invite.token,
        msUserId: invitee.msUserId!,
        email: invitee.email,
      })) as { accessToken: string; user: { tenantId: string | null; role: string } };

      // The just-issued token AND the returned profile reflect B (joined), not A (their old workspace).
      const claims = decode(result.accessToken) as { tenantId: string; role: string };
      expect(claims.tenantId).toBe(b.id);
      expect(claims.role).toBe('member');
      expect(result.user.tenantId).toBe(b.id);
      expect(result.user.role).toBe('member');
    });
  });

  describe('POST /workspaces/:id/leave', () => {
    it('lets a non-owner leave and revokes their membership', async () => {
      const b = await createTenant(ctx.db);
      const user = await createUser(ctx.db, b.id);
      await membership(b.id, user.id, 'member');

      const res = await request(ctx.server)
        .post(`/workspaces/${b.id}/leave`)
        .set('Authorization', bearer(user, b.id, 'member'));
      expect(res.status).toBe(200);

      // Membership check now fails on the next request.
      expect(await service.getRole(user.id, b.id)).toBeNull();
    });

    it('forbids an owner from leaving their own workspace', async () => {
      const b = await createTenant(ctx.db);
      const user = await createUser(ctx.db, b.id);
      await membership(b.id, user.id, 'owner');

      const res = await request(ctx.server)
        .post(`/workspaces/${b.id}/leave`)
        .set('Authorization', bearer(user, b.id, 'owner'));
      expect(res.status).toBe(403);
      expect(errorBody(res).message).toBe('An owner cannot leave their own workspace');
      expect(await service.getRole(user.id, b.id)).toBe('owner');
    });

    it('revokes tenant-scoped access on the next request after a non-owner leaves', async () => {
      const b = await createTenant(ctx.db);
      const user = await createUser(ctx.db, b.id, { role: 'member' });
      await membership(b.id, user.id, 'member');
      const authz = bearer(user, b.id, 'member');

      // Active member: a tenant-scoped read works.
      expect((await request(ctx.server).get('/members').set('Authorization', authz)).status).toBe(200);

      // After leaving, the SAME token is rejected by TenantGuard (no longer an active member).
      await request(ctx.server).post(`/workspaces/${b.id}/leave`).set('Authorization', authz);
      expect((await request(ctx.server).get('/members').set('Authorization', authz)).status).toBe(403);
    });
  });

  describe('invite create is multi-workspace aware', () => {
    it('allows inviting a user who already belongs to another workspace', async () => {
      const a = await createTenant(ctx.db);
      const b = await createTenant(ctx.db);
      const inviter = await createUser(ctx.db, b.id);
      const other = await createUser(ctx.db, a.id);
      await membership(a.id, other.id, 'owner');

      const invite = await ctx.app
        .get(InviteService)
        .create(b.id, inviter.id, { email: other.email, tenantRole: UserRole.MEMBER });
      expect(invite.email).toBe(other.email);
    });

    it('rejects inviting an existing active member of the same workspace', async () => {
      const b = await createTenant(ctx.db);
      const inviter = await createUser(ctx.db, b.id);
      const member = await createUser(ctx.db, b.id);
      await membership(b.id, member.id, 'member');

      await expect(
        ctx.app.get(InviteService).create(b.id, inviter.id, { email: member.email, tenantRole: UserRole.MEMBER }),
      ).rejects.toThrow('already a member of this workspace');
    });
  });
});
