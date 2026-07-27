import './setup/env';

import request from 'supertest';
import { eq } from 'drizzle-orm';

import { WorkspaceMemberService } from '../../src/modules/workspace/workspace-member.service';
import { ProjectService } from '../../src/modules/project/project.service';
import { users, workspaceMembers, type WorkspaceMember } from '../../src/schema';
import type { UserResponseDto } from '../../src/modules/user/dto/user.dto';
import { createTenant, createUser } from './setup/factories';
import {
  accessTokenFor,
  body,
  createTestApp,
  errorBody,
  truncateAll,
  type TestContext,
  type TestUserPayload,
} from './setup/test-app';

/**
 * STORY-012 — the member directory is scoped by `workspace_members`, not by the
 * legacy `users.tenant_id`. A user invited from another workspace keeps their
 * original `users.tenant_id`, so scoping on it hid them from the workspace they
 * had just joined and reported their global role instead of their role there.
 */
describe('STORY-012 workspace-scoped member directory', () => {
  let ctx: TestContext;
  let service: WorkspaceMemberService;

  beforeAll(async () => {
    ctx = await createTestApp();
    service = ctx.app.get(WorkspaceMemberService);
  });

  afterAll(async () => {
    await ctx?.close();
  });

  beforeEach(async () => {
    await truncateAll(ctx.db);
  });

  async function membership(tenantId: string, userId: string, role: WorkspaceMember['role']) {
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
   * The reported shape: `home` is the workspace the guest signed up in (still
   * their `users.tenant_id`), `host` is the workspace they were invited into.
   */
  async function twoWorkspaces() {
    const home = await createTenant(ctx.db);
    const host = await createTenant(ctx.db);

    const hostOwner = await createUser(ctx.db, host.id, { role: 'owner' });
    await membership(host.id, hostOwner.id, 'owner');

    const guest = await createUser(ctx.db, home.id, { role: 'owner' });
    await membership(home.id, guest.id, 'owner');
    await membership(host.id, guest.id, 'member');

    return { home, host, hostOwner, guest };
  }

  describe('GET /members', () => {
    it('lists a member invited from another workspace, with their role in this workspace', async () => {
      const { host, hostOwner, guest } = await twoWorkspaces();

      const res = await request(ctx.server)
        .get('/members')
        .set('Authorization', bearer(hostOwner, host.id, 'owner'));
      expect(res.status).toBe(200);

      const byId = new Map(body<UserResponseDto[]>(res).data.map((m) => [m.id, m]));
      expect(byId.size).toBe(2);
      // Present despite users.tenant_id still pointing at their own workspace,
      // and reported as a member here rather than the owner they are at home.
      expect(byId.get(guest.id)).toMatchObject({ email: guest.email, role: 'member', tenantId: host.id });
      expect(byId.get(hostOwner.id)).toMatchObject({ role: 'owner' });
    });

    it('excludes a user whose legacy users.tenant_id points here but who holds no membership', async () => {
      const { host, hostOwner } = await twoWorkspaces();
      const stranger = await createUser(ctx.db, host.id, { role: 'member' });

      const res = await request(ctx.server)
        .get('/members')
        .set('Authorization', bearer(hostOwner, host.id, 'owner'));
      expect(res.status).toBe(200);
      expect(body<UserResponseDto[]>(res).data.map((m) => m.id)).not.toContain(stranger.id);
    });
  });

  describe('GET /members/me/profile', () => {
    it('reports the caller their role in the active workspace, not their global one', async () => {
      const { host, guest } = await twoWorkspaces();

      const res = await request(ctx.server)
        .get('/members/me/profile')
        .set('Authorization', bearer(guest, host.id, 'member'));

      expect(res.status).toBe(200);
      expect(body<UserResponseDto>(res).data).toMatchObject({ id: guest.id, role: 'member', tenantId: host.id });
    });
  });

  describe('PATCH /members/:id', () => {
    it('writes a role change to this workspace only', async () => {
      const { home, host, hostOwner, guest } = await twoWorkspaces();

      const res = await request(ctx.server)
        .patch(`/members/${guest.id}`)
        .set('Authorization', bearer(hostOwner, host.id, 'owner'))
        .send({ role: 'admin' });

      expect(res.status).toBe(200);
      expect(body<UserResponseDto>(res).data.role).toBe('admin');
      expect(await service.getRole(guest.id, host.id)).toBe('admin');
      // Their own workspace is untouched.
      expect(await service.getRole(guest.id, home.id)).toBe('owner');
    });
  });

  describe('PATCH /members/me/profile', () => {
    it('ignores a self role change — an admin cannot promote themselves to owner', async () => {
      const { host, hostOwner } = await twoWorkspaces();
      const admin = await createUser(ctx.db, host.id, { role: 'member' });
      await membership(host.id, admin.id, 'admin');

      const res = await request(ctx.server)
        .patch('/members/me/profile')
        .set('Authorization', bearer(admin, host.id, 'admin'))
        .send({ displayName: 'Renamed', role: 'owner' });

      expect(res.status).toBe(200);
      // The name change applied; the role change was dropped.
      expect(body<UserResponseDto>(res).data).toMatchObject({ displayName: 'Renamed', role: 'admin' });
      expect(await service.getRole(admin.id, host.id)).toBe('admin');
      // The real owner is unchanged.
      expect(await service.getRole(hostOwner.id, host.id)).toBe('owner');
    });
  });

  describe('DELETE /members/:id + restore', () => {
    it('archives the membership only — the account and other workspaces survive', async () => {
      const { home, host, hostOwner, guest } = await twoWorkspaces();
      const authz = bearer(hostOwner, host.id, 'owner');

      expect((await request(ctx.server).delete(`/members/${guest.id}`).set('Authorization', authz)).status).toBe(204);

      // Gone from the active directory, listed under the archive filter.
      const active = await request(ctx.server).get('/members').set('Authorization', authz);
      expect(body<UserResponseDto[]>(active).data.map((m) => m.id)).not.toContain(guest.id);

      const archived = await request(ctx.server)
        .get('/members')
        .query({ deletedOnly: 'true' })
        .set('Authorization', authz);
      expect(body<UserResponseDto[]>(archived).data).toEqual([
        expect.objectContaining({ id: guest.id, isDeleted: true }),
      ]);

      // The account itself and their membership at home are intact.
      const [row] = await ctx.db.select().from(users).where(eq(users.id, guest.id));
      expect(row.deletedAt).toBeNull();
      expect(await service.getRole(guest.id, home.id)).toBe('owner');
    });

    it('restores an archived member with their previous role', async () => {
      const { host, hostOwner, guest } = await twoWorkspaces();
      const authz = bearer(hostOwner, host.id, 'owner');

      await request(ctx.server).delete(`/members/${guest.id}`).set('Authorization', authz);
      const res = await request(ctx.server).post(`/members/${guest.id}/restore`).set('Authorization', authz);

      expect(res.status).toBe(200);
      expect(body<UserResponseDto>(res).data).toMatchObject({ id: guest.id, role: 'member', isDeleted: false });
      expect(await service.getRole(guest.id, host.id)).toBe('member');
    });

    it('refuses to archive the workspace owner', async () => {
      const { host, hostOwner } = await twoWorkspaces();

      const res = await request(ctx.server)
        .delete(`/members/${hostOwner.id}`)
        .set('Authorization', bearer(hostOwner, host.id, 'owner'));

      expect(res.status).toBe(403);
      expect(errorBody(res).message).toBe('The workspace owner cannot be removed');
      expect(await service.getRole(hostOwner.id, host.id)).toBe('owner');
    });

    it('blocks re-assigning an archived member — the guard reads membership, not users.deleted_at', async () => {
      const { host, hostOwner, guest } = await twoWorkspaces();
      const projectService = ctx.app.get(ProjectService);

      // Active member can be assigned.
      await expect(projectService.validateAssigneesNotArchived(host.id, [guest.id])).resolves.toBeUndefined();

      // Archive them from this workspace (account stays intact, users.deleted_at null).
      await request(ctx.server)
        .delete(`/members/${guest.id}`)
        .set('Authorization', bearer(hostOwner, host.id, 'owner'));
      const [row] = await ctx.db.select().from(users).where(eq(users.id, guest.id));
      expect(row.deletedAt).toBeNull();

      // The guard must now reject them even though the account is not deleted.
      await expect(projectService.validateAssigneesNotArchived(host.id, [guest.id])).rejects.toThrow('archived member');
    });
  });
});
