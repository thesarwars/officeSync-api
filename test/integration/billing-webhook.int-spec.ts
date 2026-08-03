import './setup/env';

// Set before createTestApp() so ConfigService (re-)validated at module compile
// picks it up — .env ships STRIPE_WEBHOOK_SECRET empty for local dev.
process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test_secret_for_int_tests';

import { and, eq } from 'drizzle-orm';
import request from 'supertest';
import Stripe from 'stripe';

import { billingHistory, plans, subscriptions } from '../../src/schema';
import { EntitlementsService } from '../../src/modules/billing/entitlements.service';
import { seedPlans } from '../../scripts/seed-plans';
import { createTenant } from './setup/factories';
import { body, createTestApp, truncateAll, type TestContext } from './setup/test-app';

const WEBHOOK_SECRET = process.env.STRIPE_WEBHOOK_SECRET;

function sign(payload: string): string {
  return Stripe.webhooks.generateTestHeaderString({ payload, secret: WEBHOOK_SECRET });
}

/**
 * STORY-024 — POST /billing/webhook. Signature verification (`constructEvent`)
 * is a pure local HMAC check, so this uses the real Stripe SDK (no network) —
 * only STRIPE_CLIENT's other, network-reaching methods need a stub elsewhere.
 */
describe('STORY-024 POST /billing/webhook', () => {
  let ctx: TestContext;
  let entitlements: EntitlementsService;

  beforeAll(async () => {
    ctx = await createTestApp();
    entitlements = ctx.app.get(EntitlementsService);
  });

  afterAll(async () => {
    await ctx?.close();
  });

  beforeEach(async () => {
    await truncateAll(ctx.db);
  });

  function subscriptionUpdatedPayload(args: { eventId: string; tenantId: string; priceId: string }): string {
    const now = Math.floor(Date.now() / 1000);
    return JSON.stringify({
      id: args.eventId,
      object: 'event',
      type: 'customer.subscription.updated',
      created: now,
      data: {
        object: {
          id: 'sub_test_1',
          object: 'subscription',
          customer: 'cus_test_1',
          status: 'active',
          cancel_at_period_end: false,
          metadata: { tenantId: args.tenantId },
          items: {
            object: 'list',
            data: [
              {
                id: 'si_test_1',
                price: { id: args.priceId },
                current_period_start: now,
                current_period_end: now + 30 * 24 * 3600,
              },
            ],
          },
        },
      },
    });
  }

  it('a validly signed event flips the tenant to Pro and Entitlements reflects it live', async () => {
    await seedPlans(ctx.db); // plan rows, no subscription yet — tenant starts on Free
    const tenant = await createTenant(ctx.db);
    await ctx.db.update(plans).set({ stripePriceIdMonthly: 'price_pro_monthly' }).where(eq(plans.code, 'pro'));

    const before = await entitlements.getLimits(tenant.id);
    expect(before.guestsEnabled).toBe(false); // Free

    const payload = subscriptionUpdatedPayload({
      eventId: 'evt_test_1',
      tenantId: tenant.id,
      priceId: 'price_pro_monthly',
    });

    const res = await request(ctx.server)
      .post('/billing/webhook')
      .set('Content-Type', 'application/json')
      .set('stripe-signature', sign(payload))
      .send(payload);

    expect(res.status).toBe(200);
    expect(body<{ received: boolean }>(res).data).toEqual({ received: true });

    const [sub] = await ctx.db.select().from(subscriptions).where(eq(subscriptions.tenantId, tenant.id));
    expect(sub.status).toBe('active');
    expect(sub.stripeSubscriptionId).toBe('sub_test_1');
    expect(sub.stripeCustomerId).toBe('cus_test_1');

    const [pro] = await ctx.db.select().from(plans).where(eq(plans.code, 'pro'));
    expect(sub.planId).toBe(pro.id);

    const after = await entitlements.getLimits(tenant.id);
    expect(after.guestsEnabled).toBe(true); // Pro — live, no extra plumbing needed
  });

  it('rejects a bad signature with 400 and writes nothing', async () => {
    await seedPlans(ctx.db);
    const tenant = await createTenant(ctx.db);
    await ctx.db.update(plans).set({ stripePriceIdMonthly: 'price_pro_monthly' }).where(eq(plans.code, 'pro'));

    const payload = subscriptionUpdatedPayload({
      eventId: 'evt_bad_sig',
      tenantId: tenant.id,
      priceId: 'price_pro_monthly',
    });

    const res = await request(ctx.server)
      .post('/billing/webhook')
      .set('Content-Type', 'application/json')
      .set('stripe-signature', 't=1,v1=deadbeef')
      .send(payload);

    expect(res.status).toBe(400);

    const rows = await ctx.db.select().from(billingHistory).where(eq(billingHistory.tenantId, tenant.id));
    expect(rows).toHaveLength(0);
    const [sub] = await ctx.db.select().from(subscriptions).where(eq(subscriptions.tenantId, tenant.id));
    expect(sub).toBeUndefined();
  });

  it('rejects a missing signature header with 400', async () => {
    const payload = subscriptionUpdatedPayload({
      eventId: 'evt_no_sig',
      tenantId: '00000000-0000-0000-0000-000000000000',
      priceId: 'price_pro_monthly',
    });

    const res = await request(ctx.server)
      .post('/billing/webhook')
      .set('Content-Type', 'application/json')
      .send(payload);

    expect(res.status).toBe(400);
  });

  it('replaying the same event id is a no-op the second time (idempotent)', async () => {
    await seedPlans(ctx.db);
    const tenant = await createTenant(ctx.db);
    await ctx.db.update(plans).set({ stripePriceIdMonthly: 'price_pro_monthly' }).where(eq(plans.code, 'pro'));

    const payload = subscriptionUpdatedPayload({
      eventId: 'evt_replay_1',
      tenantId: tenant.id,
      priceId: 'price_pro_monthly',
    });
    const signature = sign(payload);

    const first = await request(ctx.server)
      .post('/billing/webhook')
      .set('Content-Type', 'application/json')
      .set('stripe-signature', signature)
      .send(payload);
    expect(first.status).toBe(200);

    const second = await request(ctx.server)
      .post('/billing/webhook')
      .set('Content-Type', 'application/json')
      .set('stripe-signature', signature)
      .send(payload);
    expect(second.status).toBe(200);

    const rows = await ctx.db
      .select()
      .from(billingHistory)
      .where(and(eq(billingHistory.tenantId, tenant.id), eq(billingHistory.stripeEventId, 'evt_replay_1')));
    expect(rows).toHaveLength(1);
  });
});
