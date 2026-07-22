import './setup/env';

import request from 'supertest';

import {
  createComment,
  createFile,
  createNote,
  createProject,
  createProjectUpdate,
  createProjectUpdateType,
  createTask,
  createTenantWithUser,
} from './setup/factories';
import { bearer, body, createTestApp, truncateAll, type TestContext } from './setup/test-app';

/**
 * STORY-001 — content reads must be scoped to the caller's tenant.
 *
 * Comments and notes carry no tenant_id, and RLS is off, so the parent
 * project/task is the only thing standing between a foreign id and another
 * tenant's data. Each endpoint is checked twice: the owning tenant still gets
 * exactly what it got before, and a second tenant asking for the same id gets
 * nothing.
 */
describe('content tenant scoping', () => {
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

  /** Two tenants, each with a project and a task, plus content on tenant A's. */
  async function seedTwoTenants() {
    const a = await createTenantWithUser(ctx.db);
    const b = await createTenantWithUser(ctx.db);

    const project = await createProject(ctx.db, { tenantId: a.tenant.id, createdBy: a.user.id });
    const task = await createTask(ctx.db, {
      tenantId: a.tenant.id,
      createdBy: a.user.id,
      projectId: project.id,
    });

    return { a, b, project, task };
  }

  describe('GET /projects/:id/comments', () => {
    it('returns the comment to the owning tenant', async () => {
      const { a, project } = await seedTwoTenants();
      const comment = await createComment(ctx.db, {
        entityType: 'project',
        entityId: project.id,
        authorId: a.user.id,
      });

      const res = await request(ctx.server)
        .get(`/projects/${project.id}/comments`)
        .set('Authorization', bearer(a.auth));

      expect(res.status).toBe(200);
      const data = body<{ id: string }[]>(res).data;
      expect(data).toHaveLength(1);
      expect(data[0].id).toBe(comment.id);
    });

    it('404s for a foreign tenant', async () => {
      const { a, b, project } = await seedTwoTenants();
      await createComment(ctx.db, { entityType: 'project', entityId: project.id, authorId: a.user.id });

      const res = await request(ctx.server)
        .get(`/projects/${project.id}/comments`)
        .set('Authorization', bearer(b.auth));

      expect(res.status).toBe(404);
    });
  });

  describe('GET /projects/:id/notes', () => {
    it('returns the note to the owning tenant', async () => {
      const { a, project } = await seedTwoTenants();
      await createNote(ctx.db, { entityType: 'project', entityId: project.id, authorId: a.user.id });

      const res = await request(ctx.server).get(`/projects/${project.id}/notes`).set('Authorization', bearer(a.auth));

      expect(res.status).toBe(200);
      expect(body<unknown[]>(res).data).toHaveLength(1);
    });

    it('404s for a foreign tenant', async () => {
      const { a, b, project } = await seedTwoTenants();
      await createNote(ctx.db, { entityType: 'project', entityId: project.id, authorId: a.user.id });

      const res = await request(ctx.server).get(`/projects/${project.id}/notes`).set('Authorization', bearer(b.auth));

      expect(res.status).toBe(404);
    });
  });

  describe('GET /projects/:id/files', () => {
    it('returns the file to the owning tenant', async () => {
      const { a, project } = await seedTwoTenants();
      await createFile(ctx.db, {
        tenantId: a.tenant.id,
        uploaderId: a.user.id,
        projectId: project.id,
        source: 'project',
      });

      const res = await request(ctx.server).get(`/projects/${project.id}/files`).set('Authorization', bearer(a.auth));

      expect(res.status).toBe(200);
      expect(body<unknown[]>(res).data).toHaveLength(1);
    });

    it('404s for a foreign tenant', async () => {
      const { a, b, project } = await seedTwoTenants();
      await createFile(ctx.db, {
        tenantId: a.tenant.id,
        uploaderId: a.user.id,
        projectId: project.id,
        source: 'project',
      });

      const res = await request(ctx.server).get(`/projects/${project.id}/files`).set('Authorization', bearer(b.auth));

      expect(res.status).toBe(404);
    });
  });

  describe('GET /projects/:id/updates', () => {
    it('returns the update to the owning tenant', async () => {
      const { a, project } = await seedTwoTenants();
      const type = await createProjectUpdateType(ctx.db, a.tenant.id);
      await createProjectUpdate(ctx.db, {
        projectId: project.id,
        updateTypeId: type.id,
        authorId: a.user.id,
      });

      const res = await request(ctx.server).get(`/projects/${project.id}/updates`).set('Authorization', bearer(a.auth));

      expect(res.status).toBe(200);
      expect(body<unknown[]>(res).data).toHaveLength(1);
    });

    it('404s for a foreign tenant', async () => {
      const { a, b, project } = await seedTwoTenants();
      const type = await createProjectUpdateType(ctx.db, a.tenant.id);
      await createProjectUpdate(ctx.db, {
        projectId: project.id,
        updateTypeId: type.id,
        authorId: a.user.id,
      });

      const res = await request(ctx.server).get(`/projects/${project.id}/updates`).set('Authorization', bearer(b.auth));

      expect(res.status).toBe(404);
    });
  });

  describe('task content', () => {
    it('returns task comments to the owning tenant and 404s for a foreign one', async () => {
      const { a, b, task } = await seedTwoTenants();
      await createComment(ctx.db, { entityType: 'task', entityId: task.id, authorId: a.user.id });

      const owner = await request(ctx.server).get(`/tasks/${task.id}/comments`).set('Authorization', bearer(a.auth));
      expect(owner.status).toBe(200);
      expect(body<unknown[]>(owner).data).toHaveLength(1);

      const foreign = await request(ctx.server).get(`/tasks/${task.id}/comments`).set('Authorization', bearer(b.auth));
      expect(foreign.status).toBe(404);
    });

    it('returns task notes to the owning tenant and 404s for a foreign one', async () => {
      const { a, b, task } = await seedTwoTenants();
      await createNote(ctx.db, { entityType: 'task', entityId: task.id, authorId: a.user.id });

      const owner = await request(ctx.server).get(`/tasks/${task.id}/notes`).set('Authorization', bearer(a.auth));
      expect(owner.status).toBe(200);
      expect(body<unknown[]>(owner).data).toHaveLength(1);

      const foreign = await request(ctx.server).get(`/tasks/${task.id}/notes`).set('Authorization', bearer(b.auth));
      expect(foreign.status).toBe(404);
    });

    it('returns task files to the owning tenant and 404s for a foreign one', async () => {
      const { a, b, task } = await seedTwoTenants();
      await createFile(ctx.db, {
        tenantId: a.tenant.id,
        uploaderId: a.user.id,
        taskId: task.id,
        source: 'task',
      });

      const owner = await request(ctx.server).get(`/tasks/${task.id}/files`).set('Authorization', bearer(a.auth));
      expect(owner.status).toBe(200);
      expect(body<unknown[]>(owner).data).toHaveLength(1);

      const foreign = await request(ctx.server).get(`/tasks/${task.id}/files`).set('Authorization', bearer(b.auth));
      expect(foreign.status).toBe(404);
    });
  });

  describe('archived parents', () => {
    it('still serves comments for a soft-deleted project to its own tenant', async () => {
      const { a } = await seedTwoTenants();
      const archived = await createProject(
        ctx.db,
        {
          tenantId: a.tenant.id,
          createdBy: a.user.id,
        },
        { deletedAt: new Date() },
      );
      await createComment(ctx.db, { entityType: 'project', entityId: archived.id, authorId: a.user.id });

      const res = await request(ctx.server)
        .get(`/projects/${archived.id}/comments`)
        .set('Authorization', bearer(a.auth));

      expect(res.status).toBe(200);
      expect(body<unknown[]>(res).data).toHaveLength(1);
    });

    it('still serves notes for a soft-deleted task to its own tenant', async () => {
      const { a } = await seedTwoTenants();
      const archived = await createTask(
        ctx.db,
        {
          tenantId: a.tenant.id,
          createdBy: a.user.id,
        },
        { deletedAt: new Date() },
      );
      await createNote(ctx.db, { entityType: 'task', entityId: archived.id, authorId: a.user.id });

      const res = await request(ctx.server).get(`/tasks/${archived.id}/notes`).set('Authorization', bearer(a.auth));

      expect(res.status).toBe(200);
      expect(body<unknown[]>(res).data).toHaveLength(1);
    });
  });
});
