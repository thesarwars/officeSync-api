import './setup/env';

import { and, eq } from 'drizzle-orm';
import request from 'supertest';

import { projectLabelToggles, taskLabelToggles } from '../../src/schema';
import {
  createProject,
  createProjectLabel,
  createProjectLabelToggle,
  createTask,
  createTaskLabel,
  createTaskLabelToggle,
  createTenantWithUser,
} from './setup/factories';
import { bearer, createTestApp, truncateAll, type TestContext } from './setup/test-app';

/**
 * STORY-001 — gantt label-event mutations must be scoped to the caller's tenant.
 *
 * These four methods already received tenantId and simply ignored it, looking
 * toggles up by project/task id alone. Each test asserts both halves: the
 * foreign tenant is rejected, and the row is genuinely untouched afterwards.
 */
describe('gantt label event tenant scoping', () => {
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

  async function seedProjectEvent() {
    const a = await createTenantWithUser(ctx.db);
    const b = await createTenantWithUser(ctx.db);

    const project = await createProject(ctx.db, { tenantId: a.tenant.id, createdBy: a.user.id });
    const label = await createProjectLabel(ctx.db, a.tenant.id);
    const toggle = await createProjectLabelToggle(ctx.db, {
      projectId: project.id,
      labelId: label.id,
      activatedBy: a.user.id,
    });

    return { a, b, project, label, toggle };
  }

  async function seedTaskEvent() {
    const a = await createTenantWithUser(ctx.db);
    const b = await createTenantWithUser(ctx.db);

    const task = await createTask(ctx.db, { tenantId: a.tenant.id, createdBy: a.user.id });
    const label = await createTaskLabel(ctx.db, a.tenant.id);
    const toggle = await createTaskLabelToggle(ctx.db, {
      taskId: task.id,
      labelId: label.id,
      activatedBy: a.user.id,
    });

    return { a, b, task, label, toggle };
  }

  const eventPath = (base: string, id: string, labelId: string, eventId: string) =>
    `/${base}/${id}/gantt/labels/${labelId}/events/${eventId}`;

  /**
   * Both fields are sent because UpdateGanttLabelEventDto declares them
   * optional but decorates neither with @IsOptional() — a partial body is
   * rejected with 400 before the handler runs. Sending both keeps these tests
   * on the tenancy behaviour they are actually about.
   */
  const labelEventPatch = () => ({
    activeFrom: new Date('2026-01-15T09:00:00Z').toISOString(),
    activeTo: new Date('2026-01-20T17:00:00Z').toISOString(),
  });

  describe('PATCH project label event', () => {
    it('succeeds for the owning tenant', async () => {
      const { a, project, label, toggle } = await seedProjectEvent();

      const res = await request(ctx.server)
        .patch(eventPath('projects', project.id, label.id, toggle.id))
        .set('Authorization', bearer(a.auth))
        .send(labelEventPatch());

      expect(res.status).toBe(204);

      const [row] = await ctx.db.select().from(projectLabelToggles).where(eq(projectLabelToggles.id, toggle.id));
      expect(row.isActive).toBe(false);
    });

    it('404s for a foreign tenant and leaves the row untouched', async () => {
      const { b, project, label, toggle } = await seedProjectEvent();

      const res = await request(ctx.server)
        .patch(eventPath('projects', project.id, label.id, toggle.id))
        .set('Authorization', bearer(b.auth))
        .send(labelEventPatch());

      expect(res.status).toBe(404);

      const [row] = await ctx.db.select().from(projectLabelToggles).where(eq(projectLabelToggles.id, toggle.id));
      expect(row.isActive).toBe(true);
      expect(row.activeTo).toBeNull();
    });
  });

  describe('DELETE project label event', () => {
    it('succeeds for the owning tenant', async () => {
      const { a, project, label, toggle } = await seedProjectEvent();

      const res = await request(ctx.server)
        .delete(eventPath('projects', project.id, label.id, toggle.id))
        .set('Authorization', bearer(a.auth));

      expect(res.status).toBe(204);

      const [row] = await ctx.db.select().from(projectLabelToggles).where(eq(projectLabelToggles.id, toggle.id));
      expect(row.deletedAt).not.toBeNull();
    });

    it('404s for a foreign tenant and leaves the row undeleted', async () => {
      const { b, project, label, toggle } = await seedProjectEvent();

      const res = await request(ctx.server)
        .delete(eventPath('projects', project.id, label.id, toggle.id))
        .set('Authorization', bearer(b.auth));

      expect(res.status).toBe(404);

      const [row] = await ctx.db
        .select()
        .from(projectLabelToggles)
        .where(and(eq(projectLabelToggles.id, toggle.id)));
      expect(row.deletedAt).toBeNull();
    });
  });

  describe('PATCH task label event', () => {
    it('succeeds for the owning tenant', async () => {
      const { a, task, label, toggle } = await seedTaskEvent();

      const res = await request(ctx.server)
        .patch(eventPath('tasks', task.id, label.id, toggle.id))
        .set('Authorization', bearer(a.auth))
        .send(labelEventPatch());

      // 200, not 204: unlike the project route this handler has no @HttpCode.
      expect(res.status).toBe(200);

      const [row] = await ctx.db.select().from(taskLabelToggles).where(eq(taskLabelToggles.id, toggle.id));
      expect(row.isActive).toBe(false);
    });

    it('404s for a foreign tenant and leaves the row untouched', async () => {
      const { b, task, label, toggle } = await seedTaskEvent();

      const res = await request(ctx.server)
        .patch(eventPath('tasks', task.id, label.id, toggle.id))
        .set('Authorization', bearer(b.auth))
        .send(labelEventPatch());

      expect(res.status).toBe(404);

      const [row] = await ctx.db.select().from(taskLabelToggles).where(eq(taskLabelToggles.id, toggle.id));
      expect(row.isActive).toBe(true);
      expect(row.activeTo).toBeNull();
    });
  });

  describe('DELETE task label event', () => {
    it('succeeds for the owning tenant', async () => {
      const { a, task, label, toggle } = await seedTaskEvent();

      const res = await request(ctx.server)
        .delete(eventPath('tasks', task.id, label.id, toggle.id))
        .set('Authorization', bearer(a.auth));

      expect(res.status).toBe(204);

      const [row] = await ctx.db.select().from(taskLabelToggles).where(eq(taskLabelToggles.id, toggle.id));
      expect(row.deletedAt).not.toBeNull();
    });

    it('404s for a foreign tenant and leaves the row undeleted', async () => {
      const { b, task, label, toggle } = await seedTaskEvent();

      const res = await request(ctx.server)
        .delete(eventPath('tasks', task.id, label.id, toggle.id))
        .set('Authorization', bearer(b.auth));

      expect(res.status).toBe(404);

      const [row] = await ctx.db.select().from(taskLabelToggles).where(eq(taskLabelToggles.id, toggle.id));
      expect(row.deletedAt).toBeNull();
    });
  });
});
