import './setup/env';

import request from 'supertest';
import { and, eq } from 'drizzle-orm';

import { WorkspaceMemberService } from '../../src/modules/workspace/workspace-member.service';
import { workspaceMembers, type WorkspaceMember } from '../../src/schema';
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
 * STORY-008 — WorkspaceMemberService owns workspace_members, and authorization
 * resolves the effective role from the *active workspace*, not the legacy
 * users.role carried on the JWT.
 */
describe('STORY-008 membership service + per-workspace role resolution', () => {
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

  // Insert a membership directly (independent of the service under test).
  async function membership(
    tenantId: string,
    userId: string,
    role: WorkspaceMember['role'],
    status: WorkspaceMember['status'] = 'active',
    deleted = false,
  ) {
    const [row] = await ctx.db
      .insert(workspaceMembers)
      .values({ tenantId, userId, role, status, joinedAt: new Date(), deletedAt: deleted ? new Date() : null })
      .returning();
    return row;
  }

  describe('WorkspaceMemberService', () => {
    it('listForUser returns every workspace with its role, name and status', async () => {
      const a = await createTenant(ctx.db);
      const b = await createTenant(ctx.db);
      const user = await createUser(ctx.db, a.id);
      await membership(a.id, user.id, 'admin');
      await membership(b.id, user.id, 'member');

      const list = await service.listForUser(user.id);
      expect(list).toHaveLength(2);

      const byTenant = new Map(list.map((m) => [m.tenantId, m]));
      expect(byTenant.get(a.id)).toMatchObject({ role: 'admin', status: 'active', name: a.name });
      expect(byTenant.get(b.id)).toMatchObject({ role: 'member', status: 'active', name: b.name });
    });

    it('getRole returns the active-workspace role, and null when not an active member', async () => {
      const a = await createTenant(ctx.db);
      const b = await createTenant(ctx.db);
      const c = await createTenant(ctx.db);
      const user = await createUser(ctx.db, a.id);
      await membership(a.id, user.id, 'admin');
      await membership(b.id, user.id, 'member', 'removed', true);

      expect(await service.getRole(user.id, a.id)).toBe('admin'); // active
      expect(await service.getRole(user.id, b.id)).toBeNull(); // removed
      expect(await service.getRole(user.id, c.id)).toBeNull(); // never a member
    });

    it('assertActiveMember returns the membership or throws for a non-member', async () => {
      const a = await createTenant(ctx.db);
      const b = await createTenant(ctx.db);
      const user = await createUser(ctx.db, a.id);
      await membership(a.id, user.id, 'member');

      await expect(service.assertActiveMember(user.id, a.id)).resolves.toMatchObject({ role: 'member' });
      await expect(service.assertActiveMember(user.id, b.id)).rejects.toThrow('not an active member');
    });

    it('addMember inserts, rejects an active duplicate, and reactivates a removed membership', async () => {
      const a = await createTenant(ctx.db);
      const user = await createUser(ctx.db, a.id);

      const added = await service.addMember(a.id, user.id, 'member', null);
      expect(added).toMatchObject({ role: 'member', status: 'active' });

      await expect(service.addMember(a.id, user.id, 'member', null)).rejects.toThrow('already a member');

      await service.removeMember(a.id, user.id);
      expect(await service.getRole(user.id, a.id)).toBeNull();

      // Re-adding reactivates the same row with the new role — no UNIQUE(tenant_id,user_id) violation.
      const readded = await service.addMember(a.id, user.id, 'admin', null);
      expect(readded.id).toBe(added.id);
      expect(readded).toMatchObject({ role: 'admin', status: 'active' });
      expect(readded.deletedAt).toBeNull();

      const rows = await ctx.db
        .select()
        .from(workspaceMembers)
        .where(and(eq(workspaceMembers.tenantId, a.id), eq(workspaceMembers.userId, user.id)));
      expect(rows).toHaveLength(1);
    });
  });

  describe('RolesGuard resolves the active-workspace role (DELETE /members/:id is @Roles(admin,owner))', () => {
    function payload(
      user: { id: string; email: string; displayName: string; msUserId: string | null },
      tenantId: string,
      jwtRole: string,
    ): TestUserPayload {
      return {
        id: user.id,
        tenantId,
        email: user.email,
        displayName: user.displayName,
        role: jwtRole,
        msUserId: user.msUserId,
      };
    }

    const bearerFor = (p: TestUserPayload) => `Bearer ${accessTokenFor(p)}`;

    const ROLE_DENIED = 'User does not have required role(s): admin, owner';

    it('denies when the workspace role is member even if the JWT role claims owner', async () => {
      const a = await createTenant(ctx.db);
      const actor = await createUser(ctx.db, a.id);
      await membership(a.id, actor.id, 'member');
      const target = await createUser(ctx.db, a.id);

      // Forged/stale JWT role 'owner' must NOT grant access — the workspace role 'member' governs.
      const res = await request(ctx.server)
        .delete(`/members/${target.id}`)
        .set('Authorization', bearerFor(payload(actor, a.id, 'owner')));

      expect(res.status).toBe(403);
      expect(errorBody(res).message).toBe(ROLE_DENIED);
    });

    it('allows when the workspace role is owner', async () => {
      const a = await createTenant(ctx.db);
      const actor = await createUser(ctx.db, a.id);
      await membership(a.id, actor.id, 'owner');
      const target = await createUser(ctx.db, a.id);

      const res = await request(ctx.server)
        .delete(`/members/${target.id}`)
        .set('Authorization', bearerFor(payload(actor, a.id, 'owner')));

      expect(res.status).not.toBe(403);
    });

    it('resolves per active workspace: admin in A passes, member in B denies (ignoring the JWT role)', async () => {
      const a = await createTenant(ctx.db);
      const b = await createTenant(ctx.db);
      const actor = await createUser(ctx.db, a.id);
      await membership(a.id, actor.id, 'admin');
      await membership(b.id, actor.id, 'member');
      const targetA = await createUser(ctx.db, a.id);
      const targetB = await createUser(ctx.db, b.id);

      // Active in A (admin) — passes, even though the JWT role says 'member'.
      const inA = await request(ctx.server)
        .delete(`/members/${targetA.id}`)
        .set('Authorization', bearerFor(payload(actor, a.id, 'member')));
      expect(inA.status).not.toBe(403);

      // Active in B (member) — denied, even though the JWT role says 'admin'.
      const inB = await request(ctx.server)
        .delete(`/members/${targetB.id}`)
        .set('Authorization', bearerFor(payload(actor, b.id, 'admin')));
      expect(inB.status).toBe(403);
      expect(errorBody(inB).message).toBe(ROLE_DENIED);
    });
  });
});
