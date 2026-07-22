import './setup/env';

import request from 'supertest';

import { createTenantWithUser } from './setup/factories';
import { bearer, body, createTestApp, truncateAll, type TestContext } from './setup/test-app';

/**
 * STORY-002 — smoke coverage for the per-call MSAL client.
 *
 * These are the two OAuth entry points that now build a client per call
 * (AuthService.initiateAuth and IntegrationService.initiateOutlookIntegration).
 * They drive the real @azure/msal-node against the real MS_CLIENT_ID from .env,
 * so a broken client configuration surfaces here rather than in production.
 *
 * The token-exchange and acquireTokenSilent halves cannot be reached without a
 * signed-in Microsoft user; the cache-isolation property those paths depend on
 * is covered deterministically in src/modules/token/token.service.spec.ts.
 *
 * Requires outbound network: MSAL resolves authority metadata from
 * login.microsoftonline.com.
 */
describe('MSAL OAuth initiate paths', () => {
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

  const authorizeEndpoint = 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize';

  describe('POST /auth/authenticate', () => {
    it('returns a Microsoft authorization URL', async () => {
      const res = await request(ctx.server).post('/auth/authenticate').query({ action: 'login' });

      expect(res.status).toBe(200);

      const data = body<{ authUrl: string; state: string; action: string }>(res).data;
      expect(data.authUrl.startsWith(authorizeEndpoint)).toBe(true);
      expect(data.authUrl).toContain(`client_id=${process.env.MS_CLIENT_ID}`);
      expect(data.action).toBe('login');
      expect(data.state).toBeTruthy();
    });

    it('gives concurrent callers distinct states', async () => {
      const responses = await Promise.all(
        Array.from({ length: 5 }, () => request(ctx.server).post('/auth/authenticate').query({ action: 'login' })),
      );

      responses.forEach((res) => expect(res.status).toBe(200));

      const states = responses.map((res) => body<{ state: string }>(res).data.state);
      expect(new Set(states).size).toBe(states.length);
    });
  });

  describe('POST /integrations/outlook/initiate', () => {
    it('returns a Microsoft authorization URL for the caller', async () => {
      const { auth } = await createTenantWithUser(ctx.db);

      const res = await request(ctx.server).post('/integrations/outlook/initiate').set('Authorization', bearer(auth));

      expect(res.status).toBe(201);

      const data = body<{ authUrl: string }>(res).data;
      expect(data.authUrl.startsWith(authorizeEndpoint)).toBe(true);
      expect(data.authUrl).toContain(`client_id=${process.env.MS_CLIENT_ID}`);
    });

    it('keeps concurrent callers on their own state', async () => {
      const first = await createTenantWithUser(ctx.db);
      const second = await createTenantWithUser(ctx.db);

      const [a, b] = await Promise.all([
        request(ctx.server).post('/integrations/outlook/initiate').set('Authorization', bearer(first.auth)),
        request(ctx.server).post('/integrations/outlook/initiate').set('Authorization', bearer(second.auth)),
      ]);

      expect(a.status).toBe(201);
      expect(b.status).toBe(201);

      const stateA = body<{ state: string }>(a).data.state;
      const stateB = body<{ state: string }>(b).data.state;
      expect(stateA).not.toBe(stateB);
    });
  });
});
