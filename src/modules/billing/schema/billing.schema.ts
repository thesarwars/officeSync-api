import { pgTable, uuid, text, timestamp, integer, boolean, jsonb, pgEnum, index } from 'drizzle-orm/pg-core';
import { relations } from 'drizzle-orm';
import { tenants } from '../../tenant/schema/tenant.schema';

/**
 * The full configurable entitlement set for a plan (EPIC-03). Stored as jsonb so
 * limits/packaging can change from the DB without a migration. A `null` numeric
 * means "unlimited"; the boolean flags gate features per plan.
 */
export type PlanLimits = {
  maxUsers: number | null;
  maxProjects: number | null;
  maxTasks: number | null;
  maxGuestsTotal: number | null; // workspace-wide guest cap; null = unlimited
  maxGuestsPerProject: number | null;
  storageBytes: number | null;
  historyDays: number | null; // null = unlimited history
  ganttEnabled: boolean;
  advancedSearch: boolean;
  followUpReminders: boolean;
  emailSignature: boolean;
  guestsEnabled: boolean;
};

/**
 * Plan interval enum
 */
export const planIntervalEnum = pgEnum('plan_interval', ['month', 'year']);

/**
 * Plans table
 * Stores available subscription plans
 */
export const plans = pgTable('plans', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  code: text('code').notNull().unique(),
  priceAmount: integer('price_amount').notNull(), // Monthly price, in cents
  priceAmountYearly: integer('price_amount_yearly'), // Yearly price, in cents (nullable)
  discountPercent: integer('discount_percent'), // Optional campaign discount (0–100)
  currency: text('currency').notNull().default('USD'),
  interval: planIntervalEnum('interval').notNull(),
  maxUsers: integer('max_users'), // Legacy; mirrored in limits.maxUsers (entitlements reads limits)
  features: text('features').$type<Record<string, any>>(),
  // The configurable entitlement set. Source of truth for the entitlements service.
  limits: jsonb('limits').$type<PlanLimits>(),
  stripeProductId: text('stripe_product_id'),
  stripePriceIdMonthly: text('stripe_price_id_monthly'),
  stripePriceIdYearly: text('stripe_price_id_yearly'),
  active: boolean('active').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
});

/**
 * Plans relations
 */
export const plansRelations = relations(plans, ({ many }) => ({
  subscriptions: many(subscriptions),
}));

/**
 * Subscription status enum
 */
export const subscriptionStatusEnum = pgEnum('subscription_status', [
  // Retained for historical rows and for Stripe-side trials (`trialing`). The
  // product's own 30-day trial, and the `trial` plan behind it, were removed.
  'trial',
  'active',
  'past_due',
  'canceled',
  'suspended',
]);

/**
 * Subscriptions table
 * Stores tenant subscription information
 */
export const subscriptions = pgTable(
  'subscriptions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .unique()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    planId: uuid('plan_id')
      .notNull()
      .references(() => plans.id),
    // Defaults to `active`, not `trial`: the trial plan is gone and a workspace with
    // no explicit status is on Free, which is a live subscription. `trial` stays in
    // the enum for historical rows and for a trial configured on the Stripe side.
    status: subscriptionStatusEnum('status').notNull().default('active'),
    stripeCustomerId: text('stripe_customer_id'),
    stripeSubscriptionId: text('stripe_subscription_id'),
    currentPeriodStart: timestamp('current_period_start', { withTimezone: true }),
    currentPeriodEnd: timestamp('current_period_end', { withTimezone: true }),
    trialEnd: timestamp('trial_end', { withTimezone: true }),
    cancelAtPeriodEnd: boolean('cancel_at_period_end').notNull().default(false),
    // Enterprise / negotiated overrides. When present, wins over the plan's limits.
    limitsOverride: jsonb('limits_override').$type<Partial<PlanLimits>>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => ({
    // Back-office subscription list filtering (EPIC-06, STORY-028).
    statusIdx: index('subscriptions_status_idx').on(table.status),
  }),
);

/**
 * Subscriptions relations
 */
export const subscriptionsRelations = relations(subscriptions, ({ one }) => ({
  tenant: one(tenants, {
    fields: [subscriptions.tenantId],
    references: [tenants.id],
  }),
  plan: one(plans, {
    fields: [subscriptions.planId],
    references: [plans.id],
  }),
}));

/**
 * Invoice status enum
 */
export const invoiceStatusEnum = pgEnum('invoice_status', ['draft', 'open', 'paid', 'void', 'uncollectible']);

/**
 * Invoices table
 * Stores billing invoice information
 */
export const invoices = pgTable(
  'invoices',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    stripeInvoiceId: text('stripe_invoice_id').unique(),
    amountDue: integer('amount_due').notNull(),
    amountPaid: integer('amount_paid').notNull().default(0),
    currency: text('currency').notNull().default('USD'),
    status: invoiceStatusEnum('status').notNull(),
    billingReason: text('billing_reason'),
    // Snapshots, not lookups (migration 0032): an invoice records what was charged
    // at the time, so a later plan rename must not relabel it.
    planName: text('plan_name'),
    invoiceNumber: text('invoice_number'),
    invoicePdfUrl: text('invoice_pdf_url'),
    hostedInvoiceUrl: text('hosted_invoice_url'),
    paidAt: timestamp('paid_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => ({
    // Back-office tenant invoice history list (EPIC-06, STORY-028).
    tenantCreatedIdx: index('invoices_tenant_created_idx').on(table.tenantId, table.createdAt.desc()),
  }),
);

/**
 * Invoices relations
 */
export const invoicesRelations = relations(invoices, ({ one }) => ({
  tenant: one(tenants, {
    fields: [invoices.tenantId],
    references: [tenants.id],
  }),
}));

/**
 * Billing history table
 * Stores all billing events and webhook payloads
 */
export const billingHistory = pgTable(
  'billing_history',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    eventType: text('event_type').notNull(),
    payload: text('payload').$type<Record<string, any>>(),
    // Stripe webhook event id (EPIC-04, STORY-024). Unique so a replayed/retried
    // webhook delivery is a no-op — see WebhookService.handleEvent.
    stripeEventId: text('stripe_event_id').unique(),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => ({
    // Back-office billing activity feed and per-tenant history (EPIC-06, STORY-028).
    occurredAtIdx: index('billing_history_occurred_at_idx').on(table.occurredAt.desc()),
    eventTypeIdx: index('billing_history_event_type_idx').on(table.eventType),
    tenantOccurredIdx: index('billing_history_tenant_occurred_idx').on(table.tenantId, table.occurredAt.desc()),
  }),
);

/**
 * Billing history relations
 */
export const billingHistoryRelations = relations(billingHistory, ({ one }) => ({
  tenant: one(tenants, {
    fields: [billingHistory.tenantId],
    references: [tenants.id],
  }),
}));

/**
 * Type inference for inserts and selects
 */
export type Plan = typeof plans.$inferSelect;
export type InsertPlan = typeof plans.$inferInsert;

export type Subscription = typeof subscriptions.$inferSelect;
export type InsertSubscription = typeof subscriptions.$inferInsert;

export type Invoice = typeof invoices.$inferSelect;
export type InsertInvoice = typeof invoices.$inferInsert;

export type BillingHistory = typeof billingHistory.$inferSelect;
export type InsertBillingHistory = typeof billingHistory.$inferInsert;
