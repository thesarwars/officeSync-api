import './setup/env';

import request from 'supertest';

import { workspaceMembers } from '../../src/schema';
import { STRIPE_CLIENT } from '../../src/modules/billing/stripe.constants';
import { createTenant, createUser, subscribeTenant } from './setup/factories';
import {
  accessTokenFor,
  body,
  createTestApp,
  truncateAll,
  type TestContext,
  type TestUserPayload,
} from './setup/test-app';

/**
 * STORY-026 — POST /billing/portal. STRIPE_CLIENT is overridden with a stub so
 * the test never reaches the real Stripe API.
 */
describe('STORY-026 POST /billing/portal', () => {
  let ctx: TestContext;

  const stripeStub = {
    customers: { create: jest.fn(() => Promise.resolve({ id: 'cus_test_456' })) },
    billingPortal: {
      sessions: { create: jest.fn(() => Promise.resolve({ url: 'https://billing.stripe.test/portal_456' })) },
    },
  };

  beforeAll(async () => {
    ctx = await createTestApp((builder) => builder.overrideProvider(STRIPE_CLIENT).useValue(stripeStub));
  });

  afterAll(async () => {
    await ctx?.close();
  });

  beforeEach(async () => {
    await truncateAll(ctx.db);
    stripeStub.customers.create.mockClear();
    stripeStub.billingPortal.sessions.create.mockClear();
  });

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

  async function workspace(role: 'owner' | 'member' = 'owner') {
    const tenant = await createTenant(ctx.db);
    const user = await createUser(ctx.db, tenant.id, { role });
    await ctx.db
      .insert(workspaceMembers)
      .values({ tenantId: tenant.id, userId: user.id, role, status: 'active', joinedAt: new Date() });
    return { tenant, user, authz: bearer(user, tenant.id, role) };
  }

  it('owner gets a Billing Portal URL', async () => {
    const { tenant, authz } = await workspace('owner');
    await subscribeTenant(ctx.db, tenant.id, 'pro');

    const res = await request(ctx.server).post('/billing/portal').set('Authorization', authz);

    expect(res.status).toBe(200);
    expect(body<{ url: string }>(res).data).toEqual({ url: 'https://billing.stripe.test/portal_456' });
    expect(stripeStub.billingPortal.sessions.create).toHaveBeenCalledWith(
      expect.objectContaining({ customer: 'cus_test_456' }),
    );
  });

  it('a non-owner is forbidden', async () => {
    const { tenant, authz } = await workspace('member');
    await subscribeTenant(ctx.db, tenant.id, 'pro');

    const res = await request(ctx.server).post('/billing/portal').set('Authorization', authz);

    expect(res.status).toBe(403);
    expect(stripeStub.billingPortal.sessions.create).not.toHaveBeenCalled();
  });
});
