/**
 * STORY-002 — the MSAL client must not be shared across concurrent callers.
 *
 * The fake client below reproduces the exact hazard: its token cache lives on
 * the instance, and acquireTokenSilent reads that cache *after* yielding to the
 * event loop. On a process-shared client, a second user deserializing their
 * cache during the first user's await silently swaps the tokens — which is what
 * the production code used to do.
 */

/** Constructed clients, in order, so a test can assert one per call. */
const constructedClients: FakeClient[] = [];

class FakeClient {
  /** Serialized cache owned by this instance. */
  private cacheData = '';

  constructor(public readonly config: unknown) {
    constructedClients.push(this);
  }

  getTokenCache() {
    return {
      deserialize: (serialized: string) => {
        this.cacheData = serialized;
      },
      serialize: () => this.cacheData,
      getAccountByHomeId: (homeAccountId: string) => {
        const parsed = JSON.parse(this.cacheData) as { homeAccountId: string };
        return Promise.resolve(parsed.homeAccountId === homeAccountId ? { homeAccountId } : null);
      },
    };
  }

  async acquireTokenSilent(): Promise<{ accessToken: string; expiresOn: Date }> {
    // Yield, giving any concurrent caller the chance to interleave.
    await new Promise((resolve) => setImmediate(resolve));

    const parsed = JSON.parse(this.cacheData) as { accessToken: string };
    return { accessToken: parsed.accessToken, expiresOn: new Date(Date.now() + 3_600_000) };
  }
}

jest.mock('@azure/msal-node', () => ({
  ConfidentialClientApplication: jest.fn().mockImplementation((config: unknown) => new FakeClient(config)),
}));

import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';

import { CryptoUtil } from '../../common/utils/crypto.util';
import { DRIZZLE_CLIENT } from '../../core/db';
import { TokenService } from './token.service';

const SECRET = 'a-test-token-encryption-secret-of-sufficient-length';
const KEY = CryptoUtil.generateKey(SECRET);

/** A user's stored MSAL cache, in the shape FakeClient understands. */
function cacheFor(userId: string): string {
  return JSON.stringify({ homeAccountId: `home-${userId}`, accessToken: `token-for-${userId}` });
}

describe('TokenService MSAL client isolation', () => {
  let service: TokenService;
  /** userId -> encrypted cache currently persisted for that user. */
  let stored: Map<string, string>;

  beforeEach(async () => {
    constructedClients.length = 0;
    stored = new Map([
      ['user-a', CryptoUtil.encrypt(cacheFor('user-a'), KEY)],
      ['user-b', CryptoUtil.encrypt(cacheFor('user-b'), KEY)],
    ]);

    // Minimal stand-ins for the two drizzle calls getAccessTokenForUser makes.
    const db = {
      query: {
        tokens: {
          findFirst: ({ where }: { where: { userId: string } }) => {
            const userId = capturedUserId(where);
            return Promise.resolve({
              userId,
              tokenCacheEnc: stored.get(userId),
              homeAccountId: `home-${userId}`,
              scopes: ['User.Read'],
              expiresAt: new Date(),
            });
          },
        },
      },
      update: () => ({
        set: (values: { tokenCacheEnc: string }) => ({
          where: (where: unknown) => {
            stored.set(capturedUserId(where), values.tokenCacheEnc);
            return Promise.resolve();
          },
        }),
      }),
    };

    const moduleRef = await Test.createTestingModule({
      providers: [
        TokenService,
        { provide: DRIZZLE_CLIENT, useValue: db },
        {
          provide: ConfigService,
          useValue: {
            get: (key: string) =>
              ({
                TOKEN_ENCRYPTION_SECRET: SECRET,
                MS_TENANT_ID: 'common',
                MS_CLIENT_ID: 'client-id',
                MS_CLIENT_SECRET: 'client-secret',
              })[key],
          },
        },
      ],
    }).compile();

    service = moduleRef.get(TokenService);
  });

  /**
   * drizzle's and()/eq() build SQL objects that reference their columns, and
   * columns reference their table — so the graph is cyclic and cannot be
   * stringified. Walk it iteratively instead, guarding against revisits, and
   * pick out the bound userId.
   */
  function capturedUserId(where: unknown): string {
    const seen = new WeakSet<object>();
    const stack: unknown[] = [where];

    while (stack.length > 0) {
      const node = stack.pop();

      if (typeof node === 'string') {
        if (node === 'user-a' || node === 'user-b') return node;
        continue;
      }
      if (typeof node !== 'object' || node === null) continue;
      if (seen.has(node)) continue;

      seen.add(node);
      stack.push(...Object.values(node as Record<string, unknown>));
    }

    throw new Error('could not recover userId from where clause');
  }

  it('returns each user their own token under concurrency', async () => {
    const [tokenA, tokenB] = await Promise.all([
      service.getAccessTokenForUser('user-a'),
      service.getAccessTokenForUser('user-b'),
    ]);

    expect(tokenA).toBe('token-for-user-a');
    expect(tokenB).toBe('token-for-user-b');
  });

  it("never persists one user's cache onto another user's row", async () => {
    await Promise.all([service.getAccessTokenForUser('user-a'), service.getAccessTokenForUser('user-b')]);

    expect(CryptoUtil.decrypt(stored.get('user-a')!, KEY)).toBe(cacheFor('user-a'));
    expect(CryptoUtil.decrypt(stored.get('user-b')!, KEY)).toBe(cacheFor('user-b'));
  });

  it('holds under repeated interleaving', async () => {
    const users = Array.from({ length: 20 }, (_, i) => (i % 2 === 0 ? 'user-a' : 'user-b'));

    const tokens = await Promise.all(users.map((userId) => service.getAccessTokenForUser(userId)));

    tokens.forEach((token, i) => expect(token).toBe(`token-for-${users[i]}`));
  });

  it('builds a separate client per call', async () => {
    await Promise.all([service.getAccessTokenForUser('user-a'), service.getAccessTokenForUser('user-b')]);

    expect(constructedClients).toHaveLength(2);
    expect(constructedClients[0]).not.toBe(constructedClients[1]);
  });
});
