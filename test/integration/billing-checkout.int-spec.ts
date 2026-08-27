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
    // EPIC-07: checkout now asks Stripe whether this customer already has a live
    // subscription before creating another one. Default to "none" so the existing
    // first-purchase cases stay first purchases.
    subscriptions: { list: jest.fn(() => Promise.resolve({ data: [] as Record<string, unknown>[] })) },
  };

  /** A minimal Stripe subscription in `status`, as `subscriptions.list` returns it. */
  const stripeSubscription = (status: string, id = 'sub_test_1') => ({
    id,
    status,
    created: 1_700_000_000,
    cancel_at_period_end: false,
    items: {
      data: [
        { id: 'si_test_1', price: { id: 'price_pro_monthly', unit_amount: 1000, recurring: { interval: 'month' } } },
      ],
    },
  });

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
    stripeStub.subscriptions.list.mockClear();
    stripeStub.subscriptions.list.mockResolvedValue({ data: [] });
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

  // STORY-040 — the invariant. Before EPIC-07 every one of these created a second
  // Stripe subscription on the same customer, and both of them billed.
  describe('STORY-040 single live subscription', () => {
    it.each(['active', 'trialing', 'past_due', 'unpaid', 'paused'])(
      'refuses checkout with 409 SUBSCRIPTION_EXISTS when a %s subscription already exists',
      async (status) => {
        const { tenant, authz } = await workspace('owner');
        await subscribeTenant(ctx.db, tenant.id, 'pro');
        // Both priced: the guard runs after price resolution, so an unpriced plan
        // would 400 before it ever reached the state check under test.
        await ctx.db.update(plans).set({ stripePriceIdMonthly: 'price_pro_monthly' }).where(eq(plans.code, 'pro'));
        await ctx.db
          .update(plans)
          .set({ stripePriceIdMonthly: 'price_business_monthly' })
          .where(eq(plans.code, 'business'));
        stripeStub.subscriptions.list.mockResolvedValue({ data: [stripeSubscription(status)] });

        const res = await request(ctx.server)
          .post('/billing/checkout')
          .set('Authorization', authz)
          .send({ planCode: 'business', interval: 'month' });

        expect(res.status).toBe(409);
        expect(errorBody(res).code).toBe('SUBSCRIPTION_EXISTS');
        expect(stripeStub.checkout.sessions.create).not.toHaveBeenCalled();
      },
    );

    it.each(['canceled', 'incomplete', 'incomplete_expired'])(
      'still allows checkout when the only subscription is %s',
      async (status) => {
        const { tenant, authz } = await workspace('owner');
        await subscribeTenant(ctx.db, tenant.id, 'pro');
        await ctx.db.update(plans).set({ stripePriceIdMonthly: 'price_pro_monthly' }).where(eq(plans.code, 'pro'));
        stripeStub.subscriptions.list.mockResolvedValue({ data: [stripeSubscription(status)] });

        const res = await request(ctx.server)
          .post('/billing/checkout')
          .set('Authorization', authz)
          .send({ planCode: 'pro', interval: 'month' });

        expect(res.status).toBe(200);
        expect(stripeStub.checkout.sessions.create).toHaveBeenCalledTimes(1);
      },
    );

    it('the old double-checkout sequence now stops at the second attempt', async () => {
      const { tenant, authz } = await workspace('owner');
      await subscribeTenant(ctx.db, tenant.id, 'pro');
      await ctx.db.update(plans).set({ stripePriceIdMonthly: 'price_pro_monthly' }).where(eq(plans.code, 'pro'));
      await ctx.db
        .update(plans)
        .set({ stripePriceIdMonthly: 'price_business_monthly' })
        .where(eq(plans.code, 'business'));

      const first = await request(ctx.server)
        .post('/billing/checkout')
        .set('Authorization', authz)
        .send({ planCode: 'pro', interval: 'month' });
      expect(first.status).toBe(200);

      // What Stripe looks like once that first session has been paid.
      stripeStub.subscriptions.list.mockResolvedValue({ data: [stripeSubscription('active')] });

      const second = await request(ctx.server)
        .post('/billing/checkout')
        .set('Authorization', authz)
        .send({ planCode: 'business', interval: 'month' });

      expect(second.status).toBe(409);
      expect(stripeStub.checkout.sessions.create).toHaveBeenCalledTimes(1);
    });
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
