import './setup/env';

import request from 'supertest';
import { eq } from 'drizzle-orm';

import { WorkspaceMemberService } from '../../src/modules/workspace/workspace-member.service';
import { EntitlementsService } from '../../src/modules/billing/entitlements.service';
import { FREE_LIMITS } from '../../src/modules/billing/plan-limits.constants';
import { subscriptions, tenants, users, workspaceMembers, type WorkspaceMember } from '../../src/schema';
import type { WorkspaceListItemDto } from '../../src/modules/workspace/dto/workspace.dto';
import { createTenant, createUser } from './setup/factories';
import {
  accessTokenFor,
  body,
  createTestApp,
  errorBody,
  truncateAll,
  type TestContext,
  type TestUserPayload,
} from './setup/test-app';

/**
 * STORY-010 — create a workspace (become its owner, capped at one owned) and
 * list all workspaces the caller belongs to.
 */
describe('STORY-010 create + list workspaces', () => {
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

  describe('POST /workspaces', () => {
    it('creates a tenant + owner membership atomically, sets last-active, and lists it', async () => {
      // The user is only a *member* elsewhere, so they may still create an owned workspace.
      const a = await createTenant(ctx.db);
      const user = await createUser(ctx.db, a.id);
      await membership(a.id, user.id, 'member');

      const res = await request(ctx.server)
        .post('/workspaces')
        .set('Authorization', bearer(user, a.id, 'member'))
        .send({ name: 'Acme Inc', companyType: 'startup', teamSize: '1-10' });

      expect(res.status).toBe(201);
      const created = body<WorkspaceListItemDto>(res).data;
      expect(created).toMatchObject({ name: 'Acme Inc', role: 'owner', status: 'active', icon: null });
      expect(created.id).toBeTruthy();

      // Owner membership persisted and last-active pointed at the new workspace.
      expect(await service.getRole(user.id, created.id)).toBe('owner');
      const [row] = await ctx.db.select().from(users).where(eq(users.id, user.id));
      expect(row.lastActiveWorkspaceId).toBe(created.id);

      // The workspace gets a real `subscriptions` row (EPIC-03 consistency), on the Free
      // plan. This used to be a trial subscription with Pro-equivalent limits; the trial
      // plan was removed, so both this path and onboarding now land on Free.
      const [subscription] = await ctx.db.select().from(subscriptions).where(eq(subscriptions.tenantId, created.id));
      expect(subscription.status).toBe('active');
      expect(subscription.trialEnd).toBeNull();

      const limits = await ctx.app.get(EntitlementsService).getLimits(created.id);
      expect(limits).toEqual(FREE_LIMITS);

      // Appears in GET /workspaces alongside the existing membership.
      const list = await request(ctx.server)
        .get('/workspaces')
        .set('Authorization', bearer(user, a.id, 'member'));
      expect(list.status).toBe(200);
      expect(body<WorkspaceListItemDto[]>(list).data.map((w) => w.id)).toEqual(
        expect.arrayContaining([a.id, created.id]),
      );
    });

    it('rejects a second owned workspace with 409 and creates no stray tenant', async () => {
      const a = await createTenant(ctx.db);
      const user = await createUser(ctx.db, a.id);
      await membership(a.id, user.id, 'owner');

      const before = (await ctx.db.select().from(tenants)).length;

      const res = await request(ctx.server)
        .post('/workspaces')
        .set('Authorization', bearer(user, a.id, 'owner'))
        .send({ name: 'Second Co' });

      expect(res.status).toBe(409);
      expect(errorBody(res).message).toBe('You can own only one workspace');

      // Transaction rolled back — no tenant leaked.
      expect((await ctx.db.select().from(tenants)).length).toBe(before);
    });

    it('the DB rejects a second active owner membership for the same user (owner-cap backstop)', async () => {
      const a = await createTenant(ctx.db);
      const b = await createTenant(ctx.db);
      const user = await createUser(ctx.db, a.id);
      await ctx.db
        .insert(workspaceMembers)
        .values({ tenantId: a.id, userId: user.id, role: 'owner', status: 'active', joinedAt: new Date() });

      await expect(
        ctx.db
          .insert(workspaceMembers)
          .values({ tenantId: b.id, userId: user.id, role: 'owner', status: 'active', joinedAt: new Date() }),
      ).rejects.toThrow();
    });
  });

  describe('GET /workspaces', () => {
    it('returns every membership with id, name, role and status', async () => {
      const a = await createTenant(ctx.db);
      const b = await createTenant(ctx.db);
      const user = await createUser(ctx.db, a.id);
      await membership(a.id, user.id, 'owner');
      await membership(b.id, user.id, 'member');

      const res = await request(ctx.server)
        .get('/workspaces')
        .set('Authorization', bearer(user, a.id, 'owner'));
      expect(res.status).toBe(200);

      const items = body<WorkspaceListItemDto[]>(res).data;
      expect(items).toHaveLength(2);
      const byId = new Map(items.map((w) => [w.id, w]));
      expect(byId.get(a.id)).toMatchObject({ name: a.name, role: 'owner', status: 'active', icon: null });
      expect(byId.get(b.id)).toMatchObject({ name: b.name, role: 'member', status: 'active', icon: null });
    });
  });
});
