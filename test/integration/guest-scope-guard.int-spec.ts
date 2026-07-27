import './setup/env';

import request from 'supertest';

import { GuestAccessService } from '../../src/modules/guest/guest-access.service';
import { activities, workspaceMembers } from '../../src/schema';
import type { ProjectResponseDto } from '../../src/modules/project/dto/project.dto';
import { createFile, createProject, createTask, createTenant, createUser } from './setup/factories';
import {
  accessTokenFor,
  body,
  createTestApp,
  truncateAll,
  type TestContext,
  type TestUserPayload,
} from './setup/test-app';

/**
 * STORY-015 — GuestScopeGuard: deny-by-default, read-only, project-scoped
 * enforcement for role='guest'. The full allow/deny matrix over the real global
 * guard chain (createTestApp boots the whole AppModule).
 */
describe('STORY-015 guest scope guard', () => {
  let ctx: TestContext;
  let guestAccess: GuestAccessService;

  beforeAll(async () => {
    ctx = await createTestApp();
    guestAccess = ctx.app.get(GuestAccessService);
  });

  afterAll(async () => {
    await ctx?.close();
  });

  beforeEach(async () => {
    await truncateAll(ctx.db);
  });

  async function member(tenantId: string, userId: string, role: 'owner' | 'admin' | 'member' | 'guest') {
    await ctx.db.insert(workspaceMembers).values({ tenantId, userId, role, status: 'active', joinedAt: new Date() });
  }

  function bearer(
    user: { id: string; email: string; displayName: string; msUserId: string | null },
    tenantId: string,
    role: string,
  ) {
    const payload: TestUserPayload = {
      id: user.id,
      tenantId,
      email: user.email,
      displayName: user.displayName,
      role,
      msUserId: user.msUserId,
    };
    return `Bearer ${accessTokenFor(payload)}`;
  }

  /**
   * One workspace, an owner, a guest scoped to projectA only, and projectB the
   * guest must never see. Each project has one task and one file.
   */
  async function scenario() {
    const tenant = await createTenant(ctx.db);
    const owner = await createUser(ctx.db, tenant.id, { role: 'owner' });
    await member(tenant.id, owner.id, 'owner');

    // The legacy users.role enum has no 'guest'; guest-ness lives in workspace_members.
    const guest = await createUser(ctx.db, null, { role: 'member' });
    await member(tenant.id, guest.id, 'guest');

    const projectA = await createProject(ctx.db, { tenantId: tenant.id, createdBy: owner.id });
    const projectB = await createProject(ctx.db, { tenantId: tenant.id, createdBy: owner.id });
    const taskA = await createTask(ctx.db, { tenantId: tenant.id, createdBy: owner.id, projectId: projectA.id });
    const taskB = await createTask(ctx.db, { tenantId: tenant.id, createdBy: owner.id, projectId: projectB.id });
    const fileA = await createFile(ctx.db, {
      tenantId: tenant.id,
      uploaderId: owner.id,
      projectId: projectA.id,
      source: 'project',
    });
    const fileB = await createFile(ctx.db, {
      tenantId: tenant.id,
      uploaderId: owner.id,
      projectId: projectB.id,
      source: 'project',
    });

    await guestAccess.grant(tenant.id, guest.id, projectA.id, owner.id);

    const guestAuth = bearer(guest, tenant.id, 'guest');
    const ownerAuth = bearer(owner, tenant.id, 'owner');
    return { tenant, owner, guest, projectA, projectB, taskA, taskB, fileA, fileB, guestAuth, ownerAuth };
  }

  const get = (path: string, auth: string) => request(ctx.server).get(path).set('Authorization', auth);

  describe('allowed reads within the guest project set', () => {
    it('reads the scoped project, its tasks, notes, comments, files, gantt', async () => {
      const s = await scenario();
      for (const path of [
        `/projects/${s.projectA.id}`,
        `/projects/${s.projectA.id}/comments`,
        `/projects/${s.projectA.id}/notes`,
        `/projects/${s.projectA.id}/files`,
        `/projects/${s.projectA.id}/gantt`,
        `/tasks/${s.taskA.id}`,
        `/tasks/${s.taskA.id}/comments`,
        `/files/${s.fileA.id}`,
      ]) {
        expect((await get(path, s.guestAuth)).status).toBe(200);
      }
    });

    it('the project list and task list return only the granted project', async () => {
      const s = await scenario();

      const projects = body<ProjectResponseDto[]>(await get('/projects', s.guestAuth)).data;
      expect(projects.map((p) => p.id)).toEqual([s.projectA.id]);

      const tasks = body<{ id: string }[]>(await get('/tasks', s.guestAuth)).data;
      expect(tasks.every((t) => t.id === s.taskA.id)).toBe(true);
    });
  });

  describe('denied reads outside the guest project set (404, no existence leak)', () => {
    it('a foreign project/task/file by id is 404', async () => {
      const s = await scenario();
      expect((await get(`/projects/${s.projectB.id}`, s.guestAuth)).status).toBe(404);
      expect((await get(`/projects/${s.projectB.id}/comments`, s.guestAuth)).status).toBe(404);
      expect((await get(`/tasks/${s.taskB.id}`, s.guestAuth)).status).toBe(404);
      expect((await get(`/files/${s.fileB.id}`, s.guestAuth)).status).toBe(404);
    });

    it('filtering a task list by a foreign project returns nothing (fails safe)', async () => {
      const s = await scenario();
      const res = await get(`/tasks?projectId=${s.projectB.id}`, s.guestAuth);
      expect(res.status).toBe(200);
      expect(body<{ id: string }[]>(res).data).toEqual([]);
    });
  });

  describe('the guest board can load its read-only catalog', () => {
    it('lets a guest read status/label catalogs (needed to render), but not write them', async () => {
      const s = await scenario();
      // These power the projects/tasks board grouping — a guest must be able to read them.
      expect((await get('/settings/projects/statuses', s.guestAuth)).status).toBe(200);
      expect((await get('/settings/tasks/statuses', s.guestAuth)).status).toBe(200);
      expect((await get('/settings/projects/labels', s.guestAuth)).status).toBe(200);

      // But not create/modify them.
      const create = await request(ctx.server)
        .post('/settings/projects/statuses')
        .set('Authorization', s.guestAuth)
        .send({ name: 'x', color: '#fff' });
      expect(create.status).toBe(403);
    });
  });

  describe('activity feed is limited to non-sensitive types for guests', () => {
    it('hides member/assignment events, shows comment/status events', async () => {
      const s = await scenario();
      await ctx.db.insert(activities).values([
        { tenantId: s.tenant.id, actorId: s.owner.id, entityType: 'project', entityId: s.projectA.id, action: 'comment_added' },
        { tenantId: s.tenant.id, actorId: s.owner.id, entityType: 'project', entityId: s.projectA.id, action: 'assignee_added' },
        { tenantId: s.tenant.id, actorId: s.owner.id, entityType: 'project', entityId: s.projectA.id, action: 'email_linked' },
      ]);

      const res = await get(`/projects/${s.projectA.id}/activities`, s.guestAuth);
      expect(res.status).toBe(200);
      const actions = body<{ data: { action: string }[] }>(res).data.data.map((a) => a.action);
      expect(actions).toContain('comment_added');
      expect(actions).not.toContain('assignee_added');
      expect(actions).not.toContain('email_linked');

      // The owner still sees everything.
      const ownerRes = await get(`/projects/${s.projectA.id}/activities`, s.ownerAuth);
      const ownerActions = body<{ data: { action: string }[] }>(ownerRes).data.data.map((a) => a.action);
      expect(ownerActions).toEqual(expect.arrayContaining(['comment_added', 'assignee_added', 'email_linked']));
    });
  });

  describe('deny-by-default: non-guest-readable endpoints are 403 for guests', () => {
    it('blocks members, teams, and internal-comms sub-routes', async () => {
      const s = await scenario();
      expect((await get('/members', s.guestAuth)).status).toBe(403);
      expect((await get('/teams', s.guestAuth)).status).toBe(403);
      expect((await get('/invites', s.guestAuth)).status).toBe(403);
      // Project emails/messages are internal communication — denied even for a scoped project.
      expect((await get(`/projects/${s.projectA.id}/emails`, s.guestAuth)).status).toBe(403);
    });
  });

  describe('read-only: every write is 403 for guests', () => {
    it('blocks create/update/delete on a project the guest can read', async () => {
      const s = await scenario();
      const w = (m: 'post' | 'patch' | 'delete', path: string) =>
        request(ctx.server)[m](path).set('Authorization', s.guestAuth).send({ name: 'x' });

      expect((await w('post', '/projects')).status).toBe(403);
      expect((await w('patch', `/projects/${s.projectA.id}`)).status).toBe(403);
      expect((await w('delete', `/projects/${s.projectA.id}`)).status).toBe(403);
      expect((await w('post', `/projects/${s.projectA.id}/comments`)).status).toBe(403);
    });
  });

  describe('non-guest roles are unaffected', () => {
    it('the owner still reads members and every project', async () => {
      const s = await scenario();
      expect((await get('/members', s.ownerAuth)).status).toBe(200);
      const projects = body<ProjectResponseDto[]>(await get('/projects', s.ownerAuth)).data;
      expect(projects.map((p) => p.id).sort()).toEqual([s.projectA.id, s.projectB.id].sort());
      // Owner reads a project the guest could not.
      expect((await get(`/projects/${s.projectB.id}`, s.ownerAuth)).status).toBe(200);
    });
  });

  describe('revocation takes effect on the next request', () => {
    it('a revoked project becomes 404 and drops out of the list', async () => {
      const s = await scenario();
      expect((await get(`/projects/${s.projectA.id}`, s.guestAuth)).status).toBe(200);

      await guestAccess.revoke(s.tenant.id, s.guest.id, s.projectA.id);

      expect((await get(`/projects/${s.projectA.id}`, s.guestAuth)).status).toBe(404);
      expect(body<ProjectResponseDto[]>(await get('/projects', s.guestAuth)).data).toEqual([]);
    });
  });
});
