import './setup/env';

import request from 'supertest';

import { CryptoUtil } from '../../src/common/utils/crypto.util';
import { createTenantWithUser } from './setup/factories';
import { bearer, body, createTestApp, errorBody, truncateAll, type TestContext } from './setup/test-app';

/**
 * STORY-005 — the integration OAuth `state` must be signed and verified.
 *
 * The callback is public and previously read userId/tenantId straight out of an
 * unsigned base64 blob, so a caller could nominate whose account the Microsoft
 * tokens were attached to.
 */
describe('integration OAuth state signing', () => {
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

  const secret = () => process.env.TOKEN_ENCRYPTION_SECRET!;

  /** Builds a state blob the way the service does, optionally mis-signing it. */
  function buildState(payloadData: Record<string, unknown>, signWith?: string): string {
    const payload = Buffer.from(JSON.stringify(payloadData)).toString('base64');
    return signWith === undefined ? payload : `${payload}.${CryptoUtil.hmac(payload, signWith)}`;
  }

  function freshPayload(overrides: Record<string, unknown> = {}) {
    return {
      type: 'ms_outlook',
      userId: '00000000-0000-4000-8000-000000000001',
      tenantId: '00000000-0000-4000-8000-000000000002',
      token: 'nonce',
      timestamp: Date.now(),
      ...overrides,
    };
  }

  const callback = (state: string) =>
    request(ctx.server).get('/integrations/outlook/callback').query({ code: 'test-code', state });

  it('issues a state carrying a valid signature', async () => {
    const { auth } = await createTenantWithUser(ctx.db);

    const res = await request(ctx.server).post('/integrations/outlook/initiate').set('Authorization', bearer(auth));

    expect(res.status).toBe(201);

    // The signed state travels inside the Microsoft authorize URL.
    const authUrl = new URL(body<{ authUrl: string }>(res).data.authUrl);
    const state = authUrl.searchParams.get('state')!;

    const separator = state.lastIndexOf('.');
    expect(separator).toBeGreaterThan(-1);

    const payload = state.slice(0, separator);
    expect(CryptoUtil.verifyHmac(payload, state.slice(separator + 1), secret())).toBe(true);

    // ...and the client still receives only the opaque nonce.
    const decoded = JSON.parse(Buffer.from(payload, 'base64').toString()) as { token: string };
    expect(body<{ state: string }>(res).data.state).toBe(decoded.token);
  });

  it('rejects an unsigned state', async () => {
    const res = await callback(buildState(freshPayload()));

    expect(res.status).toBe(400);
    expect(errorBody(res)).toMatchObject({ message: 'Invalid state parameter' });
  });

  it('rejects a state signed with the wrong secret', async () => {
    const res = await callback(buildState(freshPayload(), 'not-the-server-secret'));

    expect(res.status).toBe(400);
  });

  it('rejects a forged userId even when the rest looks well formed', async () => {
    const forged = buildState(freshPayload({ userId: 'attacker-controlled-user-id' }), 'not-the-server-secret');

    const res = await callback(forged);

    expect(res.status).toBe(400);
  });

  it('rejects a tampered payload carrying a signature for different data', async () => {
    const honest = freshPayload();
    const honestPayload = Buffer.from(JSON.stringify(honest)).toString('base64');
    const signature = CryptoUtil.hmac(honestPayload, secret());

    // Swap in a different userId but keep the signature from the honest payload.
    const tamperedPayload = Buffer.from(
      JSON.stringify({ ...honest, userId: '00000000-0000-4000-8000-0000000000ff' }),
    ).toString('base64');

    const res = await callback(`${tamperedPayload}.${signature}`);

    expect(res.status).toBe(400);
  });

  it('still rejects a correctly signed but expired state', async () => {
    const expired = buildState(freshPayload({ timestamp: Date.now() - 11 * 60 * 1000 }), secret());

    const res = await callback(expired);

    expect(res.status).toBe(400);
    expect(errorBody(res).message).toContain('expired');
  });

  /**
   * The login callback carries the same risk in sharper form: its state holds
   * the invitation metadata, so a forged one would let any Microsoft account
   * join an arbitrary workspace in an arbitrary role.
   */
  describe('login callback', () => {
    const loginCallback = (state: string) =>
      request(ctx.server).get('/auth/callback').query({ code: 'test-code', state });

    const loginPayload = (overrides: Record<string, unknown> = {}) => ({
      action: 'login',
      token: 'nonce',
      timestamp: Date.now(),
      redirectTo: null,
      metadata: null,
      ...overrides,
    });

    it('issues a signed state', async () => {
      const res = await request(ctx.server).post('/auth/authenticate').query({ action: 'login' });

      expect(res.status).toBe(200);

      const authUrl = new URL(body<{ authUrl: string }>(res).data.authUrl);
      const state = authUrl.searchParams.get('state')!;
      const separator = state.lastIndexOf('.');

      expect(separator).toBeGreaterThan(-1);
      expect(CryptoUtil.verifyHmac(state.slice(0, separator), state.slice(separator + 1), secret())).toBe(true);
    });

    it('rejects an unsigned state', async () => {
      const res = await loginCallback(buildState(loginPayload()));

      expect(res.status).toBe(400);
      expect(errorBody(res).message).toBe('Invalid state parameter');
    });

    it('rejects a forged invitation granting owner on an arbitrary workspace', async () => {
      const forged = buildState(
        loginPayload({
          action: 'invitation',
          metadata: {
            tenantId: '00000000-0000-4000-8000-00000000dead',
            tenantRole: 'owner',
            teamId: null,
            teamRole: null,
          },
        }),
        'not-the-server-secret',
      );

      const res = await loginCallback(forged);

      expect(res.status).toBe(400);
      expect(errorBody(res).message).toBe('Invalid state parameter');
    });

    it('lets a correctly signed state through state validation', async () => {
      const res = await loginCallback(buildState(loginPayload(), secret()));

      const message = errorBody(res).message;
      expect(message).not.toBe('Invalid state parameter');
      expect(message).not.toContain('expired');
    });
  });

  it('accepts a correctly signed, unexpired state past state validation', async () => {
    const res = await callback(buildState(freshPayload(), secret()));

    /**
     * The request still fails — the authorization code is fake — but it must
     * fail *after* state validation. Asserting on the message rather than the
     * status, since the downstream token-exchange failure is also a 400.
     */
    const message = errorBody(res).message;
    expect(message).not.toBe('Invalid state parameter');
    expect(message).not.toContain('expired');
  });
});
