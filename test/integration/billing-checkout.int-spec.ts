import './setup/env';

import { eq } from 'drizzle-orm';
import request from 'supertest';

import { plans, workspaceMembers } from '../../src/schema';
import { STRIPE_CLIENT } from '../../src/modules/billing/stripe.constants';
import { createTenant, createUser, subscribeTenant } from './setup/factories';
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
 * STORY-023 — POST /billing/checkout. STRIPE_CLIENT is overridden with a stub
 * so the test never reaches the real Stripe API; only the request shape and
 * the owner gate / plan-price resolution are under test here.
 */
describe('STORY-023 POST /billing/checkout', () => {
  let ctx: TestContext;

  const stripeStub = {
    customers: { create: jest.fn(() => Promise.resolve({ id: 'cus_test_123' })) },
    checkout: {
      sessions: { create: jest.fn(() => Promise.resolve({ url: 'https://checkout.stripe.test/session_123' })) },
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
    stripeStub.checkout.sessions.create.mockClear();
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

  it('owner with a valid plan + interval gets a Checkout URL', async () => {
    const { tenant, authz } = await workspace('owner');
    await subscribeTenant(ctx.db, tenant.id, 'pro'); // seeds plans + a subscription row
    await ctx.db.update(plans).set({ stripePriceIdMonthly: 'price_pro_monthly' }).where(eq(plans.code, 'pro'));

    const res = await request(ctx.server)
      .post('/billing/checkout')
      .set('Authorization', authz)
      .send({ planCode: 'pro', interval: 'month' });

    expect(res.status).toBe(200);
    expect(body<{ url: string }>(res).data).toEqual({ url: 'https://checkout.stripe.test/session_123' });
    expect(stripeStub.customers.create).toHaveBeenCalledTimes(1);
    expect(stripeStub.checkout.sessions.create).toHaveBeenCalledTimes(1);
    const [createArgs] = stripeStub.checkout.sessions.create.mock.calls[0] as unknown as [Record<string, unknown>];
    expect(createArgs).toMatchObject({
      mode: 'subscription',
      customer: 'cus_test_123',
      client_reference_id: tenant.id,
      line_items: [{ price: 'price_pro_monthly', quantity: 1 }],
    });
  });

  it('a non-owner is forbidden', async () => {
    const { tenant, authz } = await workspace('member');
    await subscribeTenant(ctx.db, tenant.id, 'pro');
    await ctx.db.update(plans).set({ stripePriceIdMonthly: 'price_pro_monthly' }).where(eq(plans.code, 'pro'));

    const res = await request(ctx.server)
      .post('/billing/checkout')
      .set('Authorization', authz)
      .send({ planCode: 'pro', interval: 'month' });

    expect(res.status).toBe(403);
    expect(stripeStub.checkout.sessions.create).not.toHaveBeenCalled();
  });

  it('rejects planCode=free (not a self-serve checkout target)', async () => {
    const { tenant, authz } = await workspace('owner');
    await subscribeTenant(ctx.db, tenant.id, 'pro');

    const res = await request(ctx.server)
      .post('/billing/checkout')
      .set('Authorization', authz)
      .send({ planCode: 'free', interval: 'month' });

    expect(res.status).toBe(400);
    expect(errorBody(res).statusCode).toBe(400);
  });

  it('rejects planCode=enterprise (negotiated, not self-serve)', async () => {
    const { tenant, authz } = await workspace('owner');
    await subscribeTenant(ctx.db, tenant.id, 'pro');

    const res = await request(ctx.server)
      .post('/billing/checkout')
      .set('Authorization', authz)
      .send({ planCode: 'enterprise', interval: 'year' });

    expect(res.status).toBe(400);
  });

  it('rejects business + year: business has no yearly Stripe price configured', async () => {
    const { tenant, authz } = await workspace('owner');
    await subscribeTenant(ctx.db, tenant.id, 'pro'); // seeds plans, incl. business w/ null priceAmountYearly

    const res = await request(ctx.server)
      .post('/billing/checkout')
      .set('Authorization', authz)
      .send({ planCode: 'business', interval: 'year' });

    expect(res.status).toBe(400);
    expect(stripeStub.checkout.sessions.create).not.toHaveBeenCalled();
  });
});
