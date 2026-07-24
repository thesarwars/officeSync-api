import './setup/env';

import request from 'supertest';

import { createProject, createTenant, createUser, subscribeTenant } from './setup/factories';
import { workspaceMembers } from '../../src/schema';
import {
  accessTokenFor,
  body,
  createTestApp,
  truncateAll,
  type TestContext,
  type TestUserPayload,
} from './setup/test-app';

/**
 * STORY-022 — billing read endpoints (subscription / usage / plans) over the
 * EntitlementsService, tenant-scoped by the JWT.
 */
describe('STORY-022 billing endpoints', () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  afterAll(async () => {
    await ctx?.close();
  });

  beforeEach(async () => {
    await truncateAll(ctx.db);
  });

  function bearer(user: { id: string; email: string; displayName: string; msUserId: string | null }, tenantId: string) {
    const payload: TestUserPayload = {
      id: user.id,
      tenantId,
      email: user.email,
      displayName: user.displayName,
      role: 'owner',
      msUserId: user.msUserId,
    };
    return `Bearer ${accessTokenFor(payload)}`;
  }

  async function workspace() {
    const tenant = await createTenant(ctx.db);
    const owner = await createUser(ctx.db, tenant.id, { role: 'owner' });
    await ctx.db
      .insert(workspaceMembers)
      .values({ tenantId: tenant.id, userId: owner.id, role: 'owner', status: 'active', joinedAt: new Date() });
    return { tenant, owner, authz: bearer(owner, tenant.id) };
  }

  it('GET /billing/subscription reports Free for a workspace with no subscription', async () => {
    const { authz } = await workspace();
    const res = await request(ctx.server).get('/billing/subscription').set('Authorization', authz);
    expect(res.status).toBe(200);
    expect(body<{ planCode: string; status: string; limits: { guestsEnabled: boolean } }>(res).data).toMatchObject({
      planCode: 'free',
      status: 'none',
      limits: { guestsEnabled: false },
    });
  });

  it('GET /billing/subscription reports Pro when subscribed', async () => {
    const { tenant, authz } = await workspace();
    await subscribeTenant(ctx.db, tenant.id, 'pro');
    const res = await request(ctx.server).get('/billing/subscription').set('Authorization', authz);
    expect(body<{ planCode: string; planName: string }>(res).data).toMatchObject({ planCode: 'pro', planName: 'Pro' });
  });

  it('GET /billing/usage returns usage vs limits', async () => {
    const { tenant, owner, authz } = await workspace();
    await createProject(ctx.db, { tenantId: tenant.id, createdBy: owner.id });

    const res = await request(ctx.server).get('/billing/usage').set('Authorization', authz);
    expect(res.status).toBe(200);
    const data = body<{ limits: { maxProjects: number }; usage: { projects: number; users: number } }>(res).data;
    expect(data.usage.projects).toBe(1);
    expect(data.usage.users).toBe(1);
    expect(data.limits.maxProjects).toBe(1); // Free
  });

  it('GET /billing/plans returns the seeded catalog', async () => {
    const { tenant, authz } = await workspace();
    await subscribeTenant(ctx.db, tenant.id, 'pro'); // seeds plans

    const res = await request(ctx.server).get('/billing/plans').set('Authorization', authz);
    expect(res.status).toBe(200);
    const codes = body<{ code: string }[]>(res).data.map((p) => p.code);
    expect(codes).toEqual(expect.arrayContaining(['free', 'pro', 'business', 'enterprise']));
  });
});
