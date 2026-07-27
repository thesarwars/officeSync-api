import './setup/env';

import request from 'supertest';
import { decode } from 'jsonwebtoken';
import { eq } from 'drizzle-orm';

import { AuthService } from '../../src/modules/auth/auth.service';
import { WorkspaceMemberService } from '../../src/modules/workspace/workspace-member.service';
import { users, workspaceMembers, type WorkspaceMember } from '../../src/schema';
import { createTenant, createUser } from './setup/factories';
import {
  accessTokenFor,
  body,
  createTestApp,
  truncateAll,
  type TestContext,
  type TestUserPayload,
} from './setup/test-app';

interface SwitchResponse {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  activeWorkspace: { tenantId: string; role: string };
}

/**
 * STORY-009 — the JWT's tenantId is the active workspace; POST /workspaces/switch
 * re-issues a token scoped to a member workspace, and login defaults to the
 * user's last-active workspace.
 */
describe('STORY-009 active-workspace switch + login default', () => {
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

  describe('POST /workspaces/switch', () => {
    it('re-issues a token scoped to a member workspace and records it as last-active', async () => {
      const a = await createTenant(ctx.db);
      const b = await createTenant(ctx.db);
      const user = await createUser(ctx.db, a.id);
      await membership(a.id, user.id, 'owner');
      await membership(b.id, user.id, 'member');

      const res = await request(ctx.server)
        .post('/workspaces/switch')
        .set('Authorization', bearer(user, a.id, 'owner'))
        .send({ workspaceId: b.id });

      expect(res.status).toBe(200);

      const data = body<SwitchResponse>(res).data;
      expect(data.activeWorkspace).toEqual({ tenantId: b.id, role: 'member' });

      // The re-issued access token is scoped to the target workspace + role.
      const claims = decode(data.accessToken) as { tenantId: string; role: string };
      expect(claims.tenantId).toBe(b.id);
      expect(claims.role).toBe('member');

      const [row] = await ctx.db.select().from(users).where(eq(users.id, user.id));
      expect(row.lastActiveWorkspaceId).toBe(b.id);
    });

    it('rejects a switch to a non-member workspace with 403 and leaves last-active unchanged', async () => {
      const a = await createTenant(ctx.db);
      const c = await createTenant(ctx.db); // user is NOT a member of c
      const user = await createUser(ctx.db, a.id);
      await membership(a.id, user.id, 'owner');
      await ctx.db.update(users).set({ lastActiveWorkspaceId: a.id }).where(eq(users.id, user.id));

      const res = await request(ctx.server)
        .post('/workspaces/switch')
        .set('Authorization', bearer(user, a.id, 'owner'))
        .send({ workspaceId: c.id });

      expect(res.status).toBe(403);

      const [row] = await ctx.db.select().from(users).where(eq(users.id, user.id));
      expect(row.lastActiveWorkspaceId).toBe(a.id);
    });
  });

  describe('POST /auth/refresh preserves the active workspace', () => {
    it('keeps the refresh token’s workspace even after last-active moved elsewhere', async () => {
      const a = await createTenant(ctx.db);
      const b = await createTenant(ctx.db);
      const user = await createUser(ctx.db, a.id);
      await membership(a.id, user.id, 'owner');
      await membership(b.id, user.id, 'member');

      // The session is scoped to A, but another tab has since switched to B.
      await ctx.db.update(users).set({ lastActiveWorkspaceId: b.id }).where(eq(users.id, user.id));

      const authService = ctx.app.get(AuthService);
      const aScoped = authService.generateTokens(
        {
          id: user.id,
          tenantId: a.id,
          email: user.email,
          displayName: user.displayName,
          role: 'owner',
          msUserId: user.msUserId,
        },
        { tenantId: a.id, role: 'owner' },
      );

      const refreshed = await authService.refreshTokens(aScoped.refreshToken);

      // Refresh honours the token's own workspace (A), not last-active (B).
      const claims = decode(refreshed.accessToken) as { tenantId: string; role: string };
      expect(claims.tenantId).toBe(a.id);
      expect(claims.role).toBe('owner');
    });

    it('falls back to last-active when the token’s workspace membership is gone', async () => {
      const a = await createTenant(ctx.db);
      const b = await createTenant(ctx.db);
      const user = await createUser(ctx.db, b.id);
      await membership(b.id, user.id, 'owner');
      await ctx.db.update(users).set({ lastActiveWorkspaceId: b.id }).where(eq(users.id, user.id));

      const authService = ctx.app.get(AuthService);
      // A token still claiming A, but the user was never (or no longer) a member of A.
      const staleToken = authService.generateTokens(
        {
          id: user.id,
          tenantId: a.id,
          email: user.email,
          displayName: user.displayName,
          role: 'owner',
          msUserId: user.msUserId,
        },
        { tenantId: a.id, role: 'owner' },
      );

      const refreshed = await authService.refreshTokens(staleToken.refreshToken);

      const claims = decode(refreshed.accessToken) as { tenantId: string; role: string };
      expect(claims.tenantId).toBe(b.id);
    });
  });

  describe('resolveActiveWorkspace (login default)', () => {
    it('prefers last-active, then an owned workspace, then the first membership; null when none', async () => {
      const a = await createTenant(ctx.db);
      const b = await createTenant(ctx.db);
      const user = await createUser(ctx.db, a.id);
      await membership(a.id, user.id, 'member');
      await membership(b.id, user.id, 'owner');

      expect(await service.resolveActiveWorkspace(user.id, a.id)).toEqual({ tenantId: a.id, role: 'member' });
      expect(await service.resolveActiveWorkspace(user.id, null)).toEqual({ tenantId: b.id, role: 'owner' });

      const orphan = await createUser(ctx.db, null);
      expect(await service.resolveActiveWorkspace(orphan.id, null)).toBeNull();
    });
  });
});
