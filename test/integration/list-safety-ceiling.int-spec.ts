import './setup/env';

import { Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import request from 'supertest';

import { LIST_SAFETY_CEILING } from '../../src/common/constants/list-limits';
import { createTenantWithUser } from './setup/factories';
import { bearer, body, createTestApp, truncateAll, type TestContext } from './setup/test-app';

/**
 * STORY-004 — unpaginated list endpoints must not return an unbounded result.
 *
 * findAll returns a tenant's whole table when page/limit are omitted and then
 * runs a per-row transform over it, so an oversized tenant could exhaust memory
 * or the connection pool. The ceiling caps that without changing the "return
 * everything" contract for tenants below it.
 */
describe('list safety ceiling', () => {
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

  it('returns every row for a tenant below the ceiling', async () => {
    const { tenant, user, auth } = await createTenantWithUser(ctx.db);
    await bulkInsertTasks(tenant.id, user.id, 25);

    const res = await request(ctx.server).get('/tasks').set('Authorization', bearer(auth));

    expect(res.status).toBe(200);
    expect(body<unknown[]>(res).data).toHaveLength(25);
  });

  it('caps a tenant above the ceiling and warns', async () => {
    const { tenant, user, auth } = await createTenantWithUser(ctx.db);
    await bulkInsertTasks(tenant.id, user.id, LIST_SAFETY_CEILING + 1);

    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    try {
      const res = await request(ctx.server).get('/tasks').set('Authorization', bearer(auth));

      expect(res.status).toBe(200);
      expect(body<unknown[]>(res).data).toHaveLength(LIST_SAFETY_CEILING);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('safety ceiling'));
    } finally {
      warn.mockRestore();
    }
  }, 120_000);

  /** Bulk insert, so the fixture cost stays in one statement. */
  async function bulkInsertTasks(tenantId: string, userId: string, count: number): Promise<void> {
    await ctx.db.execute(sql`
      INSERT INTO tasks (tenant_id, task_identifier, name, created_by)
      SELECT ${tenantId}::uuid, 'BULK-' || g, 'Bulk task ' || g, ${userId}::uuid
      FROM generate_series(1, ${count}) g
    `);
  }
});
