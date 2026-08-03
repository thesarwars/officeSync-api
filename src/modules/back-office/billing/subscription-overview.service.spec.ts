import { Test } from '@nestjs/testing';
import { SQL } from 'drizzle-orm';

import { DRIZZLE_CLIENT } from '../../../core/db';
import { ListSubscriptionsDto } from './dto/list-subscriptions.dto';
import {
  computeNormalizedMonthlyAmountCents,
  escapeLikeTerm,
  SubscriptionOverviewService,
} from './subscription-overview.service';
import type { NormalizedMonthlyAmountInput } from './subscription-overview.service';

/**
 * A chainable thenable that answers any method call (`.from()`, `.leftJoin()`, `.where()`,
 * `.groupBy()`, `.orderBy()`, `.limit()`, `.offset()`, `.innerJoin()`, ...) by returning itself,
 * and resolves to `result` when awaited — a generic stand-in for a Drizzle query builder whose
 * exact chain shape varies per call site in `SubscriptionOverviewService`.
 *
 * Deliberately does NOT exercise the `q` (search) or `sortBy=memberCount` code paths: both build
 * a correlated subquery that gets embedded into a *real* drizzle-orm `SQL` tree (via `exists()` /
 * `sql` interpolation), which needs a genuine `SQLWrapper`, not this stand-in. Verifying that SQL
 * actually executes against Postgres is integration-test territory, out of scope here.
 */
function makeChain<T>(result: T): PromiseLike<T> {
  const proxy: PromiseLike<T> = new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === 'then') {
          return (resolve: (value: T) => void) => resolve(result);
        }
        return () => proxy;
      },
    },
  ) as PromiseLike<T>;
  return proxy;
}

function buildDto(overrides: Partial<ListSubscriptionsDto> = {}): ListSubscriptionsDto {
  return Object.assign(new ListSubscriptionsDto(), overrides);
}

interface RawRowFixture {
  tenantId: string;
  workspaceName: string;
  tenantStatus: string;
  tenantCreatedAt: Date;
  subscriptionStatus: string | null;
  currentPeriodStart: Date | null;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean | null;
  stripeCustomerId: string | null;
  stripeSubscriptionId: string | null;
  hasLimitsOverride: boolean;
  planCode: string | null;
  planName: string | null;
  planInterval: string | null;
  planCurrency: string | null;
  normalizedMonthlyAmountCents: number;
}

const TENANT_A: RawRowFixture = {
  tenantId: 'tenant-a',
  workspaceName: 'Acme Inc',
  tenantStatus: 'active',
  tenantCreatedAt: new Date('2025-01-01T00:00:00.000Z'),
  subscriptionStatus: 'active',
  currentPeriodStart: new Date('2026-07-01T00:00:00.000Z'),
  currentPeriodEnd: new Date('2026-08-01T00:00:00.000Z'),
  cancelAtPeriodEnd: false,
  stripeCustomerId: 'cus_123',
  stripeSubscriptionId: 'sub_123',
  hasLimitsOverride: false,
  planCode: 'pro',
  planName: 'Pro',
  planInterval: 'month',
  planCurrency: 'USD',
  normalizedMonthlyAmountCents: 1000,
};

// A tenant with no `subscriptions` row at all — the LEFT JOIN yields nulls across the board.
const TENANT_B_FREE: RawRowFixture = {
  tenantId: 'tenant-b',
  workspaceName: 'Beta Co',
  tenantStatus: 'trial',
  tenantCreatedAt: new Date('2025-02-01T00:00:00.000Z'),
  subscriptionStatus: null,
  currentPeriodStart: null,
  currentPeriodEnd: null,
  cancelAtPeriodEnd: null,
  stripeCustomerId: null,
  stripeSubscriptionId: null,
  hasLimitsOverride: false,
  planCode: null,
  planName: null,
  planInterval: null,
  planCurrency: null,
  normalizedMonthlyAmountCents: 0,
};

async function buildService(overrides: { select?: jest.Mock; selectDistinctOn?: jest.Mock } = {}) {
  const select = overrides.select ?? jest.fn();
  const selectDistinctOn = overrides.selectDistinctOn ?? jest.fn();
  const db = { select, selectDistinctOn };

  const moduleRef = await Test.createTestingModule({
    providers: [SubscriptionOverviewService, { provide: DRIZZLE_CLIENT, useValue: db }],
  }).compile();

  return { service: moduleRef.get(SubscriptionOverviewService), db };
}

describe('escapeLikeTerm', () => {
  it('escapes %, _, and the backslash escape character itself', () => {
    expect(escapeLikeTerm('100%')).toBe('100\\%');
    expect(escapeLikeTerm('a_b')).toBe('a\\_b');
    expect(escapeLikeTerm('a\\b')).toBe('a\\\\b');
    expect(escapeLikeTerm('50%_off\\now')).toBe('50\\%\\_off\\\\now');
  });

  it('leaves an ordinary term untouched', () => {
    expect(escapeLikeTerm('acme corp')).toBe('acme corp');
  });
});

describe('computeNormalizedMonthlyAmountCents', () => {
  function baseInput(overrides: Partial<NormalizedMonthlyAmountInput> = {}): NormalizedMonthlyAmountInput {
    return {
      hasSubscription: true,
      interval: 'month',
      priceAmount: 1000,
      priceAmountYearly: null,
      discountPercent: null,
      ...overrides,
    };
  }

  it('returns priceAmount as-is for a monthly plan with no discount', () => {
    expect(computeNormalizedMonthlyAmountCents(baseInput({ interval: 'month', priceAmount: 1000 }))).toBe(1000);
  });

  it('returns round(priceAmountYearly / 12) for a yearly plan that divides evenly', () => {
    expect(
      computeNormalizedMonthlyAmountCents(baseInput({ interval: 'year', priceAmount: 999, priceAmountYearly: 12000 })),
    ).toBe(1000);
  });

  it('rounds round(priceAmountYearly / 12) for a yearly plan that does NOT divide evenly', () => {
    // 10000 / 12 = 833.33... -> 833
    expect(
      computeNormalizedMonthlyAmountCents(baseInput({ interval: 'year', priceAmount: 999, priceAmountYearly: 10000 })),
    ).toBe(833);
  });

  it('falls back to priceAmount for a yearly plan whose priceAmountYearly is null', () => {
    expect(
      computeNormalizedMonthlyAmountCents(baseInput({ interval: 'year', priceAmount: 999, priceAmountYearly: null })),
    ).toBe(999);
  });

  it('discountPercent 0 leaves the base amount unchanged', () => {
    expect(computeNormalizedMonthlyAmountCents(baseInput({ priceAmount: 1000, discountPercent: 0 }))).toBe(1000);
  });

  it('discountPercent 50 halves the base amount (rounding half away from zero)', () => {
    expect(computeNormalizedMonthlyAmountCents(baseInput({ priceAmount: 1001, discountPercent: 50 }))).toBe(501);
  });

  it('discountPercent 100 zeroes out the amount', () => {
    expect(computeNormalizedMonthlyAmountCents(baseInput({ priceAmount: 1000, discountPercent: 100 }))).toBe(0);
  });

  it('returns 0 for a Free/no-subscription row regardless of the other fields', () => {
    expect(
      computeNormalizedMonthlyAmountCents({
        hasSubscription: false,
        interval: null,
        priceAmount: 5000,
        priceAmountYearly: 60000,
        discountPercent: 0,
      }),
    ).toBe(0);
  });

  it('never returns NaN, Infinity, or a negative number, even for out-of-range/malformed input', () => {
    const adversarialInputs: NormalizedMonthlyAmountInput[] = [
      baseInput({ discountPercent: -50 }), // negative discount clamps to 0, not amplification
      baseInput({ discountPercent: 500 }), // > 100 clamps to 100
      baseInput({ priceAmount: null }), // notNull in the schema, but be defensive anyway
      baseInput({ priceAmount: -1000 }), // defensively clamp a negative amount to 0
      baseInput({ interval: 'year', priceAmountYearly: -12000, priceAmount: 500 }),
      baseInput({ priceAmount: Number.NaN }),
      baseInput({ priceAmount: Number.POSITIVE_INFINITY }),
      baseInput({ discountPercent: Number.NaN }),
      baseInput({ interval: 'year', priceAmountYearly: 0 }),
      baseInput({ priceAmount: 0, discountPercent: 100 }),
    ];

    for (const input of adversarialInputs) {
      const result = computeNormalizedMonthlyAmountCents(input);
      expect(Number.isNaN(result)).toBe(false);
      expect(Number.isFinite(result)).toBe(true);
      expect(result).toBeGreaterThanOrEqual(0);
    }
  });
});

describe('SubscriptionOverviewService', () => {
  describe('listSubscriptions', () => {
    it('lists a Free/no-subscription tenant alongside a paying one, applying the free-plan/currency defaults', async () => {
      const select = jest
        .fn()
        .mockReturnValueOnce(makeChain([{ count: 2 }])) // countTenants
        .mockReturnValueOnce(makeChain([TENANT_A, TENANT_B_FREE])) // main list query
        .mockReturnValueOnce(makeChain([{ tenantId: 'tenant-a', memberCount: 5, guestCount: 2 }])); // fetchMemberCounts
      const selectDistinctOn = jest
        .fn()
        .mockReturnValueOnce(
          makeChain([{ tenantId: 'tenant-a', payerEmail: 'owner@acme.test', payerName: 'Acme Owner' }]),
        ); // fetchPayers

      const { service } = await buildService({ select, selectDistinctOn });

      const result = await service.listSubscriptions(buildDto());

      expect(result.data).toHaveLength(2);
      expect(result.data[0]).toEqual({
        tenantId: 'tenant-a',
        workspaceName: 'Acme Inc',
        tenantStatus: 'active',
        planCode: 'pro',
        planName: 'Pro',
        subscriptionStatus: 'active',
        interval: 'month',
        currentPeriodStart: TENANT_A.currentPeriodStart,
        currentPeriodEnd: TENANT_A.currentPeriodEnd,
        cancelAtPeriodEnd: false,
        normalizedMonthlyAmountCents: 1000,
        currency: 'USD',
        hasLimitsOverride: false,
        stripeCustomerId: 'cus_123',
        stripeSubscriptionId: 'sub_123',
        memberCount: 5,
        guestCount: 2,
        payerEmail: 'owner@acme.test',
        payerName: 'Acme Owner',
        createdAt: TENANT_A.tenantCreatedAt,
      });

      // The whole point of STORY-029: a tenant with no subscriptions row is still listed, as Free.
      expect(result.data[1]).toEqual({
        tenantId: 'tenant-b',
        workspaceName: 'Beta Co',
        tenantStatus: 'trial',
        planCode: 'free',
        planName: 'Free',
        subscriptionStatus: 'none',
        interval: null,
        currentPeriodStart: null,
        currentPeriodEnd: null,
        cancelAtPeriodEnd: false,
        normalizedMonthlyAmountCents: 0,
        currency: 'USD',
        hasLimitsOverride: false,
        stripeCustomerId: null,
        stripeSubscriptionId: null,
        memberCount: 0,
        guestCount: 0,
        payerEmail: null,
        payerName: null,
        createdAt: TENANT_B_FREE.tenantCreatedAt,
      });

      expect(result.meta).toEqual({
        page: 1,
        limit: 10,
        total: 2,
        totalPages: 1,
        hasNextPage: false,
        hasPreviousPage: false,
      });

      // Bounded, page-size-independent query count: count + list + memberCounts (select) + payers
      // (selectDistinctOn) = 4 total, not one per row (STORY-029's "no N+1").
      expect(select).toHaveBeenCalledTimes(3);
      expect(selectDistinctOn).toHaveBeenCalledTimes(1);
    });

    it('falls back to createdAt desc for an unrecognized sortBy without throwing', async () => {
      // An empty result page means `fetchMemberCounts`/`fetchPayers` short-circuit before ever
      // calling `select`/`selectDistinctOn` (no tenant ids to batch), so only 2 `select` calls
      // (count + list) happen here.
      const select = jest
        .fn()
        .mockReturnValueOnce(makeChain([{ count: 0 }]))
        .mockReturnValueOnce(makeChain([]));
      const selectDistinctOn = jest.fn();

      const { service } = await buildService({ select, selectDistinctOn });

      const result = await service.listSubscriptions(buildDto({ sortBy: '; drop table tenants; --' }));

      expect(result.data).toEqual([]);
      expect(result.meta.total).toBe(0);
      expect(selectDistinctOn).not.toHaveBeenCalled();
    });

    it('accepts every allow-listed sortBy value and produces a valid SQL ORDER BY expression', async () => {
      const sortableFields: Array<ListSubscriptionsDto['sortBy']> = [
        'createdAt',
        'workspaceName',
        'subscriptionStatus',
        'currentPeriodEnd',
        'normalizedMonthlyAmountCents',
      ];

      for (const sortBy of sortableFields) {
        const orderByMock = jest.fn().mockReturnThis();
        const listChainTarget: Record<string, unknown> = { orderBy: orderByMock };
        const listChain = new Proxy(listChainTarget, {
          get(target, prop) {
            if (prop === 'then') return (resolve: (v: unknown[]) => void) => resolve([]);
            if (prop in target) return target[prop as string];
            return () => listChain;
          },
        });

        const select = jest
          .fn()
          .mockReturnValueOnce(makeChain([{ count: 0 }]))
          .mockReturnValueOnce(listChain);
        const selectDistinctOn = jest.fn();

        const { service } = await buildService({ select, selectDistinctOn });
        await service.listSubscriptions(buildDto({ sortBy }));

        // The stable `tenants.id` tiebreaker, plus the resolved primary sort — both real SQL.
        expect(orderByMock).toHaveBeenCalledTimes(1);
        const [primarySort, tiebreaker] = orderByMock.mock.calls[0] as [SQL, SQL];
        expect(primarySort).toBeInstanceOf(SQL);
        expect(tiebreaker).toBeInstanceOf(SQL);
      }
    });
  });

  describe('getSummary', () => {
    it('maps grouped counters, byStatus, byPlan, and currency-grouped amounts (never blended)', async () => {
      const select = jest
        .fn()
        .mockReturnValueOnce(
          makeChain([
            { totalOrganizations: 10, payingOrganizations: 4, atRiskOrganizations: 1, cancelingAtPeriodEnd: 2 },
          ]),
        )
        .mockReturnValueOnce(
          makeChain([
            { status: 'none', count: 6 },
            { status: 'active', count: 3 },
            { status: 'past_due', count: 1 },
          ]),
        )
        .mockReturnValueOnce(
          makeChain([
            { planCode: 'free', planName: 'Free', count: 6 },
            { planCode: 'pro', planName: 'Pro', count: 4 },
          ]),
        )
        .mockReturnValueOnce(
          makeChain([
            { currency: 'USD', amountCents: 4000, organizations: 4 },
            { currency: 'EUR', amountCents: 900, organizations: 1 },
          ]),
        );

      const { service } = await buildService({ select });

      const summary = await service.getSummary({});

      expect(summary).toEqual({
        totalOrganizations: 10,
        byStatus: [
          { status: 'none', count: 6 },
          { status: 'active', count: 3 },
          { status: 'past_due', count: 1 },
        ],
        byPlan: [
          { planCode: 'free', planName: 'Free', count: 6 },
          { planCode: 'pro', planName: 'Pro', count: 4 },
        ],
        normalizedMonthlyByCurrency: [
          { currency: 'USD', amountCents: 4000, organizations: 4 },
          { currency: 'EUR', amountCents: 900, organizations: 1 },
        ],
        payingOrganizations: 4,
        atRiskOrganizations: 1,
        cancelingAtPeriodEnd: 2,
      });

      // No blended cross-currency total anywhere in the response.
      expect(summary).not.toHaveProperty('totalAmountCents');
      expect(select).toHaveBeenCalledTimes(4);
    });

    it('defaults every counter to 0 when the platform has no tenants at all', async () => {
      const select = jest
        .fn()
        .mockReturnValueOnce(makeChain([]))
        .mockReturnValueOnce(makeChain([]))
        .mockReturnValueOnce(makeChain([]))
        .mockReturnValueOnce(makeChain([]));

      const { service } = await buildService({ select });

      const summary = await service.getSummary({});

      expect(summary).toEqual({
        totalOrganizations: 0,
        byStatus: [],
        byPlan: [],
        normalizedMonthlyByCurrency: [],
        payingOrganizations: 0,
        atRiskOrganizations: 0,
        cancelingAtPeriodEnd: 0,
      });
    });
  });
});
