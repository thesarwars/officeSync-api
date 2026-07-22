import './setup/env';

import { eq } from 'drizzle-orm';
import request from 'supertest';

import { taskSequences } from '../../src/schema';
import { createProject, createTenantWithUser } from './setup/factories';
import { bearer, body, createTestApp, truncateAll, type TestContext } from './setup/test-app';

/**
 * STORY-003 — concurrent task creation must not produce duplicate identifiers.
 *
 * getNextTaskNumber used to read the sequence and write it back as two separate
 * statements, so overlapping creates read the same number and both used it.
 */
describe('task identifier allocation under concurrency', () => {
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

  const CONCURRENCY = 50;

  it('gives 50 concurrent creates in one project 50 distinct identifiers', async () => {
    const { tenant, user, auth } = await createTenantWithUser(ctx.db);
    const project = await createProject(ctx.db, { tenantId: tenant.id, createdBy: user.id });

    const responses = await Promise.all(
      Array.from({ length: CONCURRENCY }, (_, i) =>
        request(ctx.server)
          .post('/tasks')
          .set('Authorization', bearer(auth))
          .send({ name: `Concurrent task ${i}`, projectId: project.id }),
      ),
    );

    responses.forEach((res) => expect(res.status).toBe(201));

    const identifiers = responses.map((res) => body<{ taskIdentifier: string }>(res).data.taskIdentifier);

    expect(new Set(identifiers).size).toBe(CONCURRENCY);
    // Contiguous 1..50 for this project, in some order.
    expect(identifiers.map((id) => Number(id.split('-').pop())).sort((a, b) => a - b)).toEqual(
      Array.from({ length: CONCURRENCY }, (_, i) => i + 1),
    );
  });

  it('leaves the sequence pointing just past the last identifier issued', async () => {
    const { tenant, user, auth } = await createTenantWithUser(ctx.db);
    const project = await createProject(ctx.db, { tenantId: tenant.id, createdBy: user.id });

    await Promise.all(
      Array.from({ length: CONCURRENCY }, (_, i) =>
        request(ctx.server)
          .post('/tasks')
          .set('Authorization', bearer(auth))
          .send({ name: `Concurrent task ${i}`, projectId: project.id }),
      ),
    );

    const rows = await ctx.db.select().from(taskSequences).where(eq(taskSequences.projectId, project.id));

    // Exactly one sequence row — concurrent first-creates must not each insert one.
    expect(rows).toHaveLength(1);
    expect(rows[0].nextTaskNumber).toBe(CONCURRENCY + 1);
  });

  it('gives concurrent standalone creates distinct TASK-{n} identifiers', async () => {
    const { auth } = await createTenantWithUser(ctx.db);

    const responses = await Promise.all(
      Array.from({ length: CONCURRENCY }, (_, i) =>
        request(ctx.server)
          .post('/tasks')
          .set('Authorization', bearer(auth))
          .send({ name: `Standalone task ${i}` }),
      ),
    );

    responses.forEach((res) => expect(res.status).toBe(201));

    const identifiers = responses.map((res) => body<{ taskIdentifier: string }>(res).data.taskIdentifier);

    expect(new Set(identifiers).size).toBe(CONCURRENCY);
    identifiers.forEach((id) => expect(id).toMatch(/^TASK-\d+$/));
  });

  it('keeps two projects on independent sequences', async () => {
    const { tenant, user, auth } = await createTenantWithUser(ctx.db);
    const first = await createProject(ctx.db, { tenantId: tenant.id, createdBy: user.id });
    const second = await createProject(ctx.db, { tenantId: tenant.id, createdBy: user.id });

    const responses = await Promise.all(
      [first, second].flatMap((project) =>
        Array.from({ length: 10 }, (_, i) =>
          request(ctx.server)
            .post('/tasks')
            .set('Authorization', bearer(auth))
            .send({ name: `Task ${i}`, projectId: project.id }),
        ),
      ),
    );

    responses.forEach((res) => expect(res.status).toBe(201));

    const numbersFor = (identifier: string) =>
      responses
        .map((res) => body<{ taskIdentifier: string }>(res).data.taskIdentifier)
        .filter((id) => id.startsWith(`${identifier}-`))
        .map((id) => Number(id.split('-').pop()))
        .sort((a, b) => a - b);

    expect(numbersFor(first.identifier)).toEqual(Array.from({ length: 10 }, (_, i) => i + 1));
    expect(numbersFor(second.identifier)).toEqual(Array.from({ length: 10 }, (_, i) => i + 1));
  });
});
