import type { BillingEventSeverity } from './billing-events.service';
import { deriveBillingEventSeverity, describeBillingEvent } from './billing-events.service';

describe('deriveBillingEventSeverity', () => {
  // Every event type `WebhookService.handleEvent` (src/modules/billing/webhook.service.ts)
  // has a `case` for, mapped to the severity this monitor should report for a "plain" payload
  // of that type (i.e. absent any status-transition nuance) — plus an event type
  // `WebhookService` has no case for at all, which must default to `info`.
  const table: Array<[string, BillingEventSeverity]> = [
    ['checkout.session.completed', 'info'],
    ['customer.subscription.created', 'info'],
    ['customer.subscription.updated', 'info'],
    ['customer.subscription.deleted', 'warning'],
    ['invoice.created', 'info'],
    ['invoice.finalized', 'info'],
    ['invoice.paid', 'info'],
    ['invoice.payment_failed', 'error'],
    ['payment_method.attached', 'info'],
    ['payment_method.detached', 'info'],
    ['payment_method.updated', 'info'],
    ['some.totally.unrecognized.event', 'info'],
  ];

  it.each(table)('derives severity %s -> %s', (eventType, expected) => {
    expect(deriveBillingEventSeverity(eventType, undefined)).toBe(expected);
  });

  it('marks a customer.subscription.updated event transitioning INTO past_due as warning', () => {
    const payload = {
      data: {
        object: { status: 'past_due' },
        previous_attributes: { status: 'active' },
      },
    };
    expect(deriveBillingEventSeverity('customer.subscription.updated', payload)).toBe('warning');
  });

  it('does not re-flag a customer.subscription.updated event that was already past_due', () => {
    const payload = {
      data: {
        object: { status: 'past_due' },
        previous_attributes: { status: 'past_due' },
      },
    };
    expect(deriveBillingEventSeverity('customer.subscription.updated', payload)).toBe('info');
  });

  it('treats a customer.subscription.updated event with no previous_attributes conservatively (not already past_due)', () => {
    const payload = { data: { object: { status: 'past_due' } } };
    expect(deriveBillingEventSeverity('customer.subscription.updated', payload)).toBe('warning');
  });

  it('treats the charge.failed/charge.expired family as error, even though WebhookService has no case for them', () => {
    expect(deriveBillingEventSeverity('charge.failed', undefined)).toBe('error');
    expect(deriveBillingEventSeverity('charge.expired', undefined)).toBe('error');
  });

  it('treats invoice.marked_uncollectible as warning, even though WebhookService has no case for it', () => {
    expect(deriveBillingEventSeverity('invoice.marked_uncollectible', undefined)).toBe('warning');
  });
});

describe('describeBillingEvent', () => {
  // Same vocabulary check as the severity table: every event type WebhookService.handleEvent
  // has a case for must produce a non-empty, stable summary.
  const handledEventTypes = [
    'checkout.session.completed',
    'customer.subscription.created',
    'customer.subscription.updated',
    'customer.subscription.deleted',
    'invoice.created',
    'invoice.finalized',
    'invoice.paid',
    'invoice.payment_failed',
    'payment_method.attached',
    'payment_method.detached',
    'payment_method.updated',
  ];

  it.each(handledEventTypes)('produces a stable, non-empty summary for %s', (eventType) => {
    const first = describeBillingEvent(eventType, undefined);
    expect(typeof first.summary).toBe('string');
    expect(first.summary.length).toBeGreaterThan(0);

    // Stable: calling again with the same, unchanged input produces the exact same summary.
    const second = describeBillingEvent(eventType, undefined);
    expect(second.summary).toBe(first.summary);
  });

  it('degrades to a generic, non-empty summary for an unrecognized event type instead of throwing', () => {
    expect(() => describeBillingEvent('some.totally.unrecognized.event', undefined)).not.toThrow();

    const { summary, amountCents, currency } = describeBillingEvent('some.totally.unrecognized.event', undefined);
    expect(summary).toBe('Stripe event: some.totally.unrecognized.event');
    expect(summary.length).toBeGreaterThan(0);
    expect(amountCents).toBeNull();
    expect(currency).toBeNull();
  });

  it('never throws and still returns a non-empty summary when the payload is missing the fields it wants', () => {
    const malformedPayloads: unknown[] = [
      undefined,
      null,
      {},
      { data: {} },
      { data: { object: {} } },
      'not an object',
      42,
      ['array'],
    ];

    for (const payload of malformedPayloads) {
      expect(() => describeBillingEvent('invoice.paid', payload)).not.toThrow();
      const result = describeBillingEvent('invoice.paid', payload);
      expect(result.summary).toBe('Invoice paid');
      expect(result.amountCents).toBeNull();
      expect(result.currency).toBeNull();
    }
  });

  it('extracts amountCents/currency from a well-formed payload', () => {
    const payload = { data: { object: { amount_paid: 1999, currency: 'usd' } } };
    const result = describeBillingEvent('invoice.paid', payload);
    expect(result.amountCents).toBe(1999);
    expect(result.currency).toBe('USD');
  });
});
