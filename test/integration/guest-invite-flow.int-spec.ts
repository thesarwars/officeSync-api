import './setup/env';

import request from 'supertest';
import { eq } from 'drizzle-orm';

import { InviteService } from '../../src/modules/invite/invite.service';
import { GuestAccessService } from '../../src/modules/guest/guest-access.service';
import { WorkspaceMemberService } from '../../src/modules/workspace/workspace-member.service';
import { MailerService } from '../../src/modules/mailer/mailer.service';
import { UserRole } from '../../src/modules/user/dto/user.dto';
import { users, workspaceMembers } from '../../src/schema';
import { createProject, createTenant, createUser, subscribeTenant } from './setup/factories';
import {
  accessTokenFor,
  body,
  createTestApp,
  truncateAll,
  type TestContext,
  type TestUserPayload,
} from './setup/test-app';

/**
 * STORY-016 — guest invite flow. A guest invite provisions, in one transaction,
 * a (possibly new) user, an active guest membership, and one grant per project;
 * the admin Guests directory lists and revokes them.
 */
describe('STORY-016 guest invite flow', () => {
  let ctx: TestContext;
  let inviteService: InviteService;
  let guestAccess: GuestAccessService;
  let members: WorkspaceMemberService;

  beforeAll(async () => {
    ctx = await createTestApp();
    inviteService = ctx.app.get(InviteService);
    guestAccess = ctx.app.get(GuestAccessService);
    members = ctx.app.get(WorkspaceMemberService);
    // Guest invite emails point at /guest; don't actually send in tests.
    jest.spyOn(ctx.app.get(MailerService), 'sendGuestInviteEmail').mockResolvedValue(undefined);
  });

  afterAll(async () => {
    await ctx?.close();
  });

  beforeEach(async () => {
    await truncateAll(ctx.db);
  });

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

  async function workspace() {
    const tenant = await createTenant(ctx.db);
    // Guests require a plan with guestsEnabled (EPIC-03) — put the workspace on Pro.
    await subscribeTenant(ctx.db, tenant.id, 'pro');
    const owner = await createUser(ctx.db, tenant.id, { role: 'owner' });
    await ctx.db
      .insert(workspaceMembers)
      .values({ tenantId: tenant.id, userId: owner.id, role: 'owner', status: 'active', joinedAt: new Date() });
    const projectA = await createProject(ctx.db, { tenantId: tenant.id, createdBy: owner.id });
    const projectB = await createProject(ctx.db, { tenantId: tenant.id, createdBy: owner.id });
    return { tenant, owner, projectA, projectB };
  }

  describe('provisioning', () => {
    it('creates a new guest user, an active guest membership, and one grant per project', async () => {
      const { tenant, owner, projectA, projectB } = await workspace();

      const invite = await inviteService.create(tenant.id, owner.id, {
        email: 'guest@external.test',
        role: 'guest',
        projectIds: [projectA.id, projectB.id],
      });

      expect(invite.isGuest).toBe(true);
      expect(invite.projectIds).toEqual(expect.arrayContaining([projectA.id, projectB.id]));

      const [guestUser] = await ctx.db.select().from(users).where(eq(users.email, 'guest@external.test'));
      expect(guestUser.msUserId).toBeNull();
      expect(await members.getRole(guestUser.id, tenant.id)).toBe('guest');
      expect((await guestAccess.listProjectIds(guestUser.id, tenant.id)).sort()).toEqual(
        [projectA.id, projectB.id].sort(),
      );
    });

    it('reuses an existing account (member of another workspace) — no duplicate user', async () => {
      const { tenant, owner, projectA } = await workspace();
      // An existing user who owns a different workspace.
      const other = await createTenant(ctx.db);
      const existing = await createUser(ctx.db, other.id, { role: 'owner' });
      await ctx.db
        .insert(workspaceMembers)
        .values({ tenantId: other.id, userId: existing.id, role: 'owner', status: 'active', joinedAt: new Date() });

      await inviteService.create(tenant.id, owner.id, {
        email: existing.email,
        role: 'guest',
        projectIds: [projectA.id],
      });

      const rows = await ctx.db.select().from(users).where(eq(users.email, existing.email));
      expect(rows).toHaveLength(1);
      expect(await members.getRole(existing.id, tenant.id)).toBe('guest');
      expect(await members.getRole(existing.id, other.id)).toBe('owner'); // untouched
    });

    it('rejects a project that does not belong to the workspace', async () => {
      const { tenant, owner } = await workspace();
      const foreign = await workspace();

      await expect(
        inviteService.create(tenant.id, owner.id, {
          email: 'g@external.test',
          role: 'guest',
          projectIds: [foreign.projectA.id],
        }),
      ).rejects.toThrow('do not belong to this workspace');
    });

    it('rejects a guest invite with no projects', async () => {
      const { tenant, owner } = await workspace();
      await expect(
        inviteService.create(tenant.id, owner.id, { email: 'g@external.test', role: 'guest', projectIds: [] }),
      ).rejects.toThrow('at least one project');
    });

    it('refuses to turn an existing active member of this workspace into a guest', async () => {
      const { tenant, owner, projectA } = await workspace();
      const member = await createUser(ctx.db, tenant.id, { role: 'member' });
      await ctx.db
        .insert(workspaceMembers)
        .values({ tenantId: tenant.id, userId: member.id, role: 'member', status: 'active', joinedAt: new Date() });

      await expect(
        inviteService.create(tenant.id, owner.id, {
          email: member.email,
          role: 'guest',
          projectIds: [projectA.id],
        }),
      ).rejects.toThrow('already a member of this workspace');
    });
  });

  describe('GET /guests + DELETE /guests/:userId', () => {
    it('lists guests with their projects and revokes them', async () => {
      const { tenant, owner, projectA, projectB } = await workspace();
      await inviteService.create(tenant.id, owner.id, {
        email: 'guest@external.test',
        role: 'guest',
        projectIds: [projectA.id, projectB.id],
      });
      const [guestUser] = await ctx.db.select().from(users).where(eq(users.email, 'guest@external.test'));
      const authz = bearer(owner, tenant.id, 'owner');

      const listed = body<{ userId: string; email: string; projects: { projectId: string }[] }[]>(
        await request(ctx.server).get('/guests').set('Authorization', authz),
      ).data;
      expect(listed).toHaveLength(1);
      expect(listed[0]).toMatchObject({ userId: guestUser.id, email: 'guest@external.test' });
      expect(listed[0].projects).toHaveLength(2);

      // Revoke one project.
      expect(
        (
          await request(ctx.server)
            .delete(`/guests/${guestUser.id}?projectId=${projectA.id}`)
            .set('Authorization', authz)
        ).status,
      ).toBe(204);
      expect(await guestAccess.listProjectIds(guestUser.id, tenant.id)).toEqual([projectB.id]);

      // Revoke the rest — a full revoke also removes the guest membership.
      expect((await request(ctx.server).delete(`/guests/${guestUser.id}`).set('Authorization', authz)).status).toBe(
        204,
      );
      expect(await guestAccess.listProjectIds(guestUser.id, tenant.id)).toEqual([]);
      expect(body<unknown[]>(await request(ctx.server).get('/guests').set('Authorization', authz)).data).toEqual([]);
      expect(await members.getRole(guestUser.id, tenant.id)).toBeNull();
    });

    it('lets an ordinary member view the guest list', async () => {
      const { tenant, owner, projectA } = await workspace();
      const member = await createUser(ctx.db, tenant.id, { role: 'member' });
      await ctx.db
        .insert(workspaceMembers)
        .values({ tenantId: tenant.id, userId: member.id, role: 'member', status: 'active', joinedAt: new Date() });
      await inviteService.create(tenant.id, owner.id, {
        email: 'guest@external.test',
        role: 'guest',
        projectIds: [projectA.id],
      });

      // `GET /guests` is widened past the controller's admin-shaped default because
      // `GET /members` carries no role guard at all: a member who can see who is in the
      // workspace should also see who has been let into it. Denying this rendered a load
      // failure on the Guests tab for every ordinary member.
      const res = await request(ctx.server)
        .get('/guests')
        .set('Authorization', bearer(member, tenant.id, 'member'));
      expect(res.status).toBe(200);
      expect(body<{ email: string }[]>(res).data).toHaveLength(1);
      expect(body<{ email: string }[]>(res).data[0].email).toBe('guest@external.test');
    });

    it('still forbids a member from revoking a guest', async () => {
      const { tenant, owner, projectA } = await workspace();
      const member = await createUser(ctx.db, tenant.id, { role: 'member' });
      await ctx.db
        .insert(workspaceMembers)
        .values({ tenantId: tenant.id, userId: member.id, role: 'member', status: 'active', joinedAt: new Date() });
      await inviteService.create(tenant.id, owner.id, {
        email: 'guest@external.test',
        role: 'guest',
        projectIds: [projectA.id],
      });
      const [guestUser] = await ctx.db.select().from(users).where(eq(users.email, 'guest@external.test'));

      // Read was widened, write was not — the mutating routes keep the class default.
      const res = await request(ctx.server)
        .delete(`/guests/${guestUser.id}`)
        .set('Authorization', bearer(member, tenant.id, 'member'));
      expect(res.status).toBe(403);
      expect(await guestAccess.listProjectIds(guestUser.id, tenant.id)).toEqual([projectA.id]);
    });

    it('forbids a guest from reaching the admin guest directory', async () => {
      const { tenant, owner, projectA } = await workspace();
      await inviteService.create(tenant.id, owner.id, {
        email: 'guest@external.test',
        role: 'guest',
        projectIds: [projectA.id],
      });
      const [guestUser] = await ctx.db.select().from(users).where(eq(users.email, 'guest@external.test'));

      const res = await request(ctx.server)
        .get('/guests')
        .set('Authorization', bearer(guestUser, tenant.id, 'guest'));
      expect(res.status).toBe(403);
    });
  });

  // Sanity: the normal member invite path is unaffected by the guest branch.
  it('still creates a normal member invite when role is omitted', async () => {
    const { tenant, owner } = await workspace();
    jest.spyOn(ctx.app.get(MailerService), 'sendInvitationEmail').mockResolvedValue(undefined);

    const invite = await inviteService.create(tenant.id, owner.id, {
      email: 'member@external.test',
      tenantRole: UserRole.MEMBER,
    });
    expect(invite.isGuest).toBe(false);
    expect(invite.status).toBe('pending');
  });
});
