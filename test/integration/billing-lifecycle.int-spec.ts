import './setup/env';

import { eq } from 'drizzle-orm';
import request from 'supertest';

import { plans, subscriptions, workspaceMembers } from '../../src/schema';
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
 * EPIC-07 — the subscription lifecycle endpoints: `POST /billing/change-plan`
 * (STORY-041) and `POST /billing/cancel` / `POST /billing/resume` (STORY-042).
 *
 * STRIPE_CLIENT is stubbed, so what is under test is our side of the contract:
 * which Stripe call is made, with which proration behaviour, and which requests
 * are refused before any Stripe call happens at all. Whether Stripe then charges
 * the right amount is Stripe's job and is verified separately in test mode.
 */
describe('EPIC-07 subscription lifecycle', () => {
  let ctx: TestContext;

  /** A Stripe subscription as `subscriptions.list` returns it. */
  const stripeSubscription = (
    overrides: {
      status?: string;
      priceId?: string;
      unitAmount?: number;
      interval?: 'month' | 'year';
      cancelAtPeriodEnd?: boolean;
    } = {},
  ) => ({
    id: 'sub_test_1',
    status: overrides.status ?? 'active',
    created: 1_700_000_000,
    cancel_at_period_end: overrides.cancelAtPeriodEnd ?? false,
    items: {
      data: [
        {
          id: 'si_test_1',
          current_period_end: 1_800_000_000,
          price: {
            id: overrides.priceId ?? 'price_pro_monthly',
            unit_amount: overrides.unitAmount ?? 1000,
            recurring: { interval: overrides.interval ?? 'month' },
          },
        },
      ],
    },
  });

  /** Stripe Link, as Checkout leaves it: no `card` object anywhere on it. */
  const linkPaymentMethod = {
    id: 'pm_link_1',
    type: 'link',
    link: { email: 'owner@example.test' },
    billing_details: { email: 'owner@example.test' },
  };

  const cardPaymentMethod = {
    id: 'pm_card_1',
    type: 'card',
    card: { brand: 'visa', last4: '4242', exp_month: 4, exp_year: 2030 },
    billing_details: { email: null },
  };

  const stripeStub = {
    customers: {
      create: jest.fn(() => Promise.resolve({ id: 'cus_test_123' })),
      retrieve: jest.fn(() =>
        Promise.resolve({
          deleted: false,
          invoice_settings: { default_payment_method: null as Record<string, unknown> | null },
        }),
      ),
    },
    paymentMethods: {
      retrieve: jest.fn((id: string) =>
        Promise.resolve(id === 'pm_link_1' ? linkPaymentMethod : cardPaymentMethod),
      ),
      list: jest.fn(() => Promise.resolve({ data: [] as Record<string, unknown>[] })),
    },
    checkout: { sessions: { create: jest.fn(() => Promise.resolve({ url: 'https://checkout.stripe.test/s' })) } },
    subscriptions: {
      list: jest.fn(() => Promise.resolve({ data: [] as Record<string, unknown>[] })),
      update: jest.fn((_id: string, params: Record<string, unknown>) =>
        Promise.resolve({
          ...stripeSubscription(),
          cancel_at_period_end: params.cancel_at_period_end ?? false,
        }),
      ),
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
    stripeStub.subscriptions.list.mockClear();
    stripeStub.subscriptions.update.mockClear();
    stripeStub.customers.retrieve.mockClear();
    stripeStub.paymentMethods.retrieve.mockClear();
    stripeStub.paymentMethods.list.mockClear();
    stripeStub.subscriptions.list.mockResolvedValue({ data: [] });
    stripeStub.customers.retrieve.mockResolvedValue({
      deleted: false,
      invoice_settings: { default_payment_method: null },
    });
    stripeStub.paymentMethods.list.mockResolvedValue({ data: [] });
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

  /** A workspace on `planCode`, with every Stripe price id populated. */
  async function workspace(role: 'owner' | 'member' = 'owner', planCode = 'pro') {
    const tenant = await createTenant(ctx.db);
    const user = await createUser(ctx.db, tenant.id, { role });
    await ctx.db
      .insert(workspaceMembers)
      .values({ tenantId: tenant.id, userId: user.id, role, status: 'active', joinedAt: new Date() });
    await subscribeTenant(ctx.db, tenant.id, planCode);

    await ctx.db
      .update(plans)
      .set({ stripePriceIdMonthly: 'price_pro_monthly', stripePriceIdYearly: 'price_pro_yearly' })
      .where(eq(plans.code, 'pro'));
    // Business has no yearly list price seeded, so give it one here — the yearly
    // interval is otherwise unreachable and half the direction cases with it.
    await ctx.db
      .update(plans)
      .set({
        stripePriceIdMonthly: 'price_business_monthly',
        stripePriceIdYearly: 'price_business_yearly',
        priceAmountYearly: 25500,
      })
      .where(eq(plans.code, 'business'));

    return { tenant, user, authz: bearer(user, tenant.id, role) };
  }

  /** The params of the single `subscriptions.update` call. */
  const updateParams = () =>
    (stripeStub.subscriptions.update.mock.calls[0] as unknown as [string, Record<string, unknown>])[1];

  describe('STORY-041 POST /billing/change-plan', () => {
    it('upgrades Pro → Business and invoices the difference immediately', async () => {
      const { authz } = await workspace('owner');
      stripeStub.subscriptions.list.mockResolvedValue({ data: [stripeSubscription()] });

      const res = await request(ctx.server)
        .post('/billing/change-plan')
        .set('Authorization', authz)
        .send({ planCode: 'business', interval: 'month' });

      expect(res.status).toBe(200);
      expect(body<{ direction: string }>(res).data).toMatchObject({
        planCode: 'business',
        interval: 'month',
        direction: 'upgrade',
      });
      expect(stripeStub.subscriptions.update).toHaveBeenCalledTimes(1);
      expect(updateParams()).toMatchObject({
        items: [{ id: 'si_test_1', price: 'price_business_monthly' }],
        proration_behavior: 'always_invoice',
        payment_behavior: 'error_if_incomplete',
      });
      // The invariant: re-priced in place, never a second subscription.
      expect(stripeStub.checkout.sessions.create).not.toHaveBeenCalled();
    });

    it('downgrades Business → Pro on the same interval and credits the next invoice', async () => {
      const { authz } = await workspace('owner', 'business');
      stripeStub.subscriptions.list.mockResolvedValue({
        data: [stripeSubscription({ priceId: 'price_business_monthly', unitAmount: 2500 })],
      });

      const res = await request(ctx.server)
        .post('/billing/change-plan')
        .set('Authorization', authz)
        .send({ planCode: 'pro', interval: 'month' });

      expect(res.status).toBe(200);
      expect(body<{ direction: string }>(res).data.direction).toBe('downgrade');
      expect(updateParams()).toMatchObject({ proration_behavior: 'create_prorations' });
      expect(updateParams()).not.toHaveProperty('payment_behavior');
    });

    it('treats Pro-monthly → Pro-yearly as a downgrade in money but still invoices now', async () => {
      // 1000/mo annualises to 12000; the yearly price is 10200. Cheaper per year,
      // yet the customer owes the year up front because the cycle restarts.
      const { authz } = await workspace('owner');
      stripeStub.subscriptions.list.mockResolvedValue({ data: [stripeSubscription()] });

      const res = await request(ctx.server)
        .post('/billing/change-plan')
        .set('Authorization', authz)
        .send({ planCode: 'pro', interval: 'year' });

      expect(res.status).toBe(200);
      expect(body<{ direction: string }>(res).data.direction).toBe('downgrade');
      expect(updateParams()).toMatchObject({
        items: [{ id: 'si_test_1', price: 'price_pro_yearly' }],
        proration_behavior: 'always_invoice',
      });
    });

    it('counts Pro-yearly → Business-monthly as an upgrade even though it is one step up the ladder', async () => {
      const { authz } = await workspace('owner');
      stripeStub.subscriptions.list.mockResolvedValue({
        data: [stripeSubscription({ priceId: 'price_pro_yearly', unitAmount: 10200, interval: 'year' })],
      });

      const res = await request(ctx.server)
        .post('/billing/change-plan')
        .set('Authorization', authz)
        .send({ planCode: 'business', interval: 'month' });

      expect(res.status).toBe(200);
      expect(body<{ direction: string }>(res).data.direction).toBe('upgrade');
    });

    it('409 NO_ACTIVE_SUBSCRIPTION when the workspace has never paid', async () => {
      const { authz } = await workspace('owner');

      const res = await request(ctx.server)
        .post('/billing/change-plan')
        .set('Authorization', authz)
        .send({ planCode: 'business', interval: 'month' });

      expect(res.status).toBe(409);
      expect(errorBody(res).code).toBe('NO_ACTIVE_SUBSCRIPTION');
      expect(stripeStub.subscriptions.update).not.toHaveBeenCalled();
    });

    it('409 ALREADY_ON_PLAN when the target price is the one already billed', async () => {
      const { authz } = await workspace('owner');
      stripeStub.subscriptions.list.mockResolvedValue({ data: [stripeSubscription()] });

      const res = await request(ctx.server)
        .post('/billing/change-plan')
        .set('Authorization', authz)
        .send({ planCode: 'pro', interval: 'month' });

      expect(res.status).toBe(409);
      expect(errorBody(res).code).toBe('ALREADY_ON_PLAN');
      expect(stripeStub.subscriptions.update).not.toHaveBeenCalled();
    });

    it('a non-owner is forbidden', async () => {
      const { authz } = await workspace('member');
      stripeStub.subscriptions.list.mockResolvedValue({ data: [stripeSubscription()] });

      const res = await request(ctx.server)
        .post('/billing/change-plan')
        .set('Authorization', authz)
        .send({ planCode: 'business', interval: 'month' });

      expect(res.status).toBe(403);
      expect(stripeStub.subscriptions.update).not.toHaveBeenCalled();
    });

    it('rejects free and enterprise as change-plan targets', async () => {
      const { authz } = await workspace('owner');
      stripeStub.subscriptions.list.mockResolvedValue({ data: [stripeSubscription()] });

      for (const planCode of ['free', 'enterprise']) {
        const res = await request(ctx.server)
          .post('/billing/change-plan')
          .set('Authorization', authz)
          .send({ planCode, interval: 'month' });
        expect(res.status).toBe(400);
      }
      expect(stripeStub.subscriptions.update).not.toHaveBeenCalled();
    });
  });

  describe('STORY-042 cancel / resume', () => {
    it('cancel schedules the subscription to end at the period boundary', async () => {
      const { authz } = await workspace('owner');
      stripeStub.subscriptions.list.mockResolvedValue({ data: [stripeSubscription()] });

      const res = await request(ctx.server).post('/billing/cancel').set('Authorization', authz).send();

      expect(res.status).toBe(200);
      expect(body<{ cancelAtPeriodEnd: boolean; currentPeriodEnd: string | null }>(res).data).toMatchObject({
        cancelAtPeriodEnd: true,
      });
      expect(stripeStub.subscriptions.update).toHaveBeenCalledWith('sub_test_1', { cancel_at_period_end: true });
    });

    it('cancel does not delete the subscription outright', async () => {
      const { authz } = await workspace('owner');
      stripeStub.subscriptions.list.mockResolvedValue({ data: [stripeSubscription()] });

      await request(ctx.server).post('/billing/cancel').set('Authorization', authz).send();

      // Access has to survive to the period end that was already paid for.
      expect(updateParams()).not.toHaveProperty('cancel_at');
      expect(Object.keys(updateParams())).toEqual(['cancel_at_period_end']);
    });

    it('resume clears a scheduled cancellation', async () => {
      const { authz } = await workspace('owner');
      stripeStub.subscriptions.list.mockResolvedValue({ data: [stripeSubscription({ cancelAtPeriodEnd: true })] });

      const res = await request(ctx.server).post('/billing/resume').set('Authorization', authz).send();

      expect(res.status).toBe(200);
      expect(stripeStub.subscriptions.update).toHaveBeenCalledWith('sub_test_1', { cancel_at_period_end: false });
    });

    it('409 NOT_SCHEDULED_TO_CANCEL when resuming a subscription that is renewing normally', async () => {
      const { authz } = await workspace('owner');
      stripeStub.subscriptions.list.mockResolvedValue({ data: [stripeSubscription()] });

      const res = await request(ctx.server).post('/billing/resume').set('Authorization', authz).send();

      expect(res.status).toBe(409);
      expect(errorBody(res).code).toBe('NOT_SCHEDULED_TO_CANCEL');
      expect(stripeStub.subscriptions.update).not.toHaveBeenCalled();
    });

    it('409 NO_ACTIVE_SUBSCRIPTION when a Free workspace tries to cancel', async () => {
      const { authz } = await workspace('owner', 'free');

      const res = await request(ctx.server).post('/billing/cancel').set('Authorization', authz).send();

      expect(res.status).toBe(409);
      expect(errorBody(res).code).toBe('NO_ACTIVE_SUBSCRIPTION');
    });

    it('a non-owner can neither cancel nor resume', async () => {
      const { authz } = await workspace('member');
      stripeStub.subscriptions.list.mockResolvedValue({ data: [stripeSubscription({ cancelAtPeriodEnd: true })] });

      for (const path of ['/billing/cancel', '/billing/resume']) {
        const res = await request(ctx.server).post(path).set('Authorization', authz).send();
        expect(res.status).toBe(403);
      }
      expect(stripeStub.subscriptions.update).not.toHaveBeenCalled();
    });
  });

  // Regression: a workspace that had just paid showed "No payment method on file".
  // The method was a Stripe Link one attached to the subscription, and the old read
  // looked only at the customer's invoice settings and only for `type: 'card'`.
  describe('GET /billing/payment-method', () => {
    /** Point our row at a Stripe customer, which is what the read gates on. */
    async function withCustomer(tenantId: string) {
      await ctx.db
        .update(subscriptions)
        .set({ stripeCustomerId: 'cus_test_123' })
        .where(eq(subscriptions.tenantId, tenantId));
    }

    it('reports the Link method the subscription will actually be charged on', async () => {
      const { tenant, authz } = await workspace('owner');
      await withCustomer(tenant.id);
      stripeStub.subscriptions.list.mockResolvedValue({
        data: [{ ...stripeSubscription(), default_payment_method: 'pm_link_1' }],
      });

      const res = await request(ctx.server).get('/billing/payment-method').set('Authorization', authz);

      expect(res.status).toBe(200);
      expect(body<{ paymentMethod: { type: string; email: string; brand: string | null } }>(res).data.paymentMethod)
        .toMatchObject({ type: 'link', email: 'owner@example.test', brand: null, last4: null });
    });

    it('reports brand and last4 when the method is a card', async () => {
      const { tenant, authz } = await workspace('owner');
      await withCustomer(tenant.id);
      stripeStub.subscriptions.list.mockResolvedValue({
        data: [{ ...stripeSubscription(), default_payment_method: 'pm_card_1' }],
      });

      const res = await request(ctx.server).get('/billing/payment-method').set('Authorization', authz);

      expect(body<{ paymentMethod: Record<string, unknown> }>(res).data.paymentMethod).toMatchObject({
        type: 'card',
        brand: 'visa',
        last4: '4242',
        expMonth: 4,
        expYear: 2030,
      });
    });

    it("falls back to the customer's default when the subscription carries none", async () => {
      const { tenant, authz } = await workspace('owner');
      await withCustomer(tenant.id);
      stripeStub.subscriptions.list.mockResolvedValue({ data: [stripeSubscription()] });
      stripeStub.customers.retrieve.mockResolvedValue({
        deleted: false,
        invoice_settings: { default_payment_method: cardPaymentMethod },
      });

      const res = await request(ctx.server).get('/billing/payment-method').set('Authorization', authz);

      expect(body<{ paymentMethod: Record<string, unknown> }>(res).data.paymentMethod).toMatchObject({
        type: 'card',
        last4: '4242',
      });
    });

    it('falls back to any method attached to the customer, whatever its type', async () => {
      const { tenant, authz } = await workspace('owner');
      await withCustomer(tenant.id);
      stripeStub.subscriptions.list.mockResolvedValue({ data: [] });
      stripeStub.paymentMethods.list.mockResolvedValue({ data: [linkPaymentMethod] });

      const res = await request(ctx.server).get('/billing/payment-method').set('Authorization', authz);

      expect(body<{ paymentMethod: { type: string } }>(res).data.paymentMethod).toMatchObject({ type: 'link' });
      // The old code passed `type: 'card'` here, which is what hid Link entirely.
      expect(stripeStub.paymentMethods.list).toHaveBeenCalledWith({ customer: 'cus_test_123', limit: 1 });
    });

    it('returns null when the workspace has no Stripe customer at all', async () => {
      const { authz } = await workspace('owner', 'free');

      const res = await request(ctx.server).get('/billing/payment-method').set('Authorization', authz);

      expect(res.status).toBe(200);
      expect(body<{ paymentMethod: null }>(res).data.paymentMethod).toBeNull();
    });
  });

  describe('GET /billing/subscription', () => {
    it('reports hasStripeSubscription=false for a workspace that has never paid', async () => {
      const { authz } = await workspace('owner', 'free');

      const res = await request(ctx.server).get('/billing/subscription').set('Authorization', authz);

      expect(res.status).toBe(200);
      expect(body<{ hasStripeSubscription: boolean }>(res).data.hasStripeSubscription).toBe(false);
    });
  });
});
