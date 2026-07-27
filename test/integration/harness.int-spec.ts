import './setup/env';

import request from 'supertest';

import { createTenantWithUser } from './setup/factories';
import { bearer, body, createTestApp, truncateAll, type TestContext } from './setup/test-app';

/**
 * Proves the integration harness itself works: the app boots against the test
 * database, migrations are applied, factories insert, and a minted token
 * satisfies the global JwtAuthGuard. If this fails, every other integration
 * spec is untrustworthy.
 */
describe('integration harness', () => {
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

  it('serves a public route', async () => {
    const res = await request(ctx.server).get('/healthz');
    expect(res.status).toBe(200);
  });

  it('rejects an unauthenticated request to a guarded route', async () => {
    const res = await request(ctx.server).get('/projects');
    expect(res.status).toBe(401);
  });

  it('accepts a minted token on a guarded route', async () => {
    const { auth } = await createTenantWithUser(ctx.db);

    const res = await request(ctx.server).get('/projects').set('Authorization', bearer(auth));

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ success: true });
  });

  it('truncates between tests', async () => {
    const { auth } = await createTenantWithUser(ctx.db);

    const res = await request(ctx.server).get('/projects').set('Authorization', bearer(auth));

    expect(res.status).toBe(200);
    expect(body<unknown[]>(res).data).toEqual([]);
  });
});
