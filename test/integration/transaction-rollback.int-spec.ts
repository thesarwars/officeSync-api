import './setup/env';

import { eq } from 'drizzle-orm';

import { AuthService } from '../../src/modules/auth/auth.service';
import { BillingService } from '../../src/modules/billing/billing.service';
import { InviteService } from '../../src/modules/invite/invite.service';
import { OnboardingService } from '../../src/modules/onboarding/onboarding.service';
import { TeamService } from '../../src/modules/team/team.service';
import { subscriptions, tenantPreferences, tenants, teamMembers, users } from '../../src/schema';
import { createTenant, createUser } from './setup/factories';
import { createTestApp, truncateAll, type TestContext } from './setup/test-app';

/**
 * STORY-003 — multi-table writes must roll back as a unit.
 *
 * Both flows previously ran their steps on separate pooled connections, so a
 * failure partway through left the row set inconsistent. startTrial even opened
 * a transaction but discarded the handle, so nothing joined it.
 *
 * Each test forces a failure in the middle step by spying on the delegate the
 * flow calls, then asserts the earlier writes did not survive.
 */
describe('multi-table write rollback', () => {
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

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('onboarding startTrial', () => {
    it('completes all three writes together', async () => {
      const tenant = await createTenant(ctx.db, { onboarded: false, status: 'onboarding' });

      await ctx.app.get(OnboardingService).startTrial(tenant.id);

      const [row] = await ctx.db.select().from(tenants).where(eq(tenants.id, tenant.id));
      expect(row.onboarded).toBe(true);
      expect(await ctx.db.select().from(subscriptions).where(eq(subscriptions.tenantId, tenant.id))).toHaveLength(1);
      expect(
        await ctx.db.select().from(tenantPreferences).where(eq(tenantPreferences.tenantId, tenant.id)),
      ).toHaveLength(1);
    });

    it('leaves the tenant un-onboarded when the subscription write fails', async () => {
      const tenant = await createTenant(ctx.db, { onboarded: false, status: 'onboarding' });

      jest
        .spyOn(ctx.app.get(BillingService), 'createDefaultSubscription')
        .mockRejectedValueOnce(new Error('forced failure in step 2'));

      await expect(ctx.app.get(OnboardingService).startTrial(tenant.id)).rejects.toThrow('forced failure in step 2');

      // Step 1 must not have survived on its own.
      const [row] = await ctx.db.select().from(tenants).where(eq(tenants.id, tenant.id));
      expect(row.onboarded).toBe(false);
      expect(row.onboardedAt).toBeNull();

      expect(await ctx.db.select().from(subscriptions).where(eq(subscriptions.tenantId, tenant.id))).toHaveLength(0);
      expect(
        await ctx.db.select().from(tenantPreferences).where(eq(tenantPreferences.tenantId, tenant.id)),
      ).toHaveLength(0);
    });

    it('leaves nothing behind when the preferences write fails', async () => {
      const tenant = await createTenant(ctx.db, { onboarded: false, status: 'onboarding' });

      jest
        .spyOn(ctx.app.get(OnboardingService)['tenantService'], 'createDefaultPreferences')
        .mockRejectedValueOnce(new Error('forced failure in step 3'));

      await expect(ctx.app.get(OnboardingService).startTrial(tenant.id)).rejects.toThrow('forced failure in step 3');

      const [row] = await ctx.db.select().from(tenants).where(eq(tenants.id, tenant.id));
      expect(row.onboarded).toBe(false);
      expect(await ctx.db.select().from(subscriptions).where(eq(subscriptions.tenantId, tenant.id))).toHaveLength(0);
    });
  });

  describe('invite acceptance', () => {
    type InvitationCallback = (
      msProfile: unknown,
      tokenResponse: unknown,
      stateData: unknown,
      serializedTokenCache: string,
    ) => Promise<unknown>;

    /**
     * handleInvitationCallback is private, and its real signature wants MSAL's
     * full AuthenticationResult. Neither matters to these assertions, so reach
     * it through a structural view.
     */
    function invitationTarget(): { handleInvitationCallback: InvitationCallback } {
      return ctx.app.get<AuthService, { handleInvitationCallback: InvitationCallback }>(AuthService);
    }

    /**
     * Drives handleInvitationCallback directly: reaching it over HTTP would
     * require a real Microsoft authorization code.
     */
    async function acceptInvitation(args: {
      tenantId: string;
      teamId?: string;
      inviteToken?: string;
      msUserId: string;
      email: string;
    }) {
      return invitationTarget().handleInvitationCallback(
        {
          id: args.msUserId,
          displayName: 'Invited Person',
          mail: args.email,
          userPrincipalName: args.email,
        },
        { accessToken: 'test-access-token', account: null, scopes: [] },
        {
          action: 'invitation',
          token: 'state-token',
          timestamp: Date.now(),
          metadata: {
            tenantId: args.tenantId,
            tenantRole: 'member',
            teamId: args.teamId ?? null,
            teamRole: args.teamId ? 'member' : null,
            inviteToken: args.inviteToken,
          },
        },
        'serialized-cache',
      );
    }

    it('does not join the user or consume the invite when addMember fails', async () => {
      const tenant = await createTenant(ctx.db);
      const inviter = await createUser(ctx.db, tenant.id);
      const invitee = await createUser(ctx.db, null, { role: 'member' });

      const team = await ctx.app.get(TeamService).create(tenant.id, inviter.id, {
        name: 'Engineering',
        identifier: 'ENG',
      });

      const invite = await ctx.app.get(InviteService).create(tenant.id, inviter.id, {
        email: invitee.email,
        tenantRole: 'member',
        teamId: team.id,
      } as never);

      jest.spyOn(ctx.app.get(TeamService), 'addMember').mockRejectedValueOnce(new Error('forced failure in addMember'));

      await expect(
        acceptInvitation({
          tenantId: tenant.id,
          teamId: team.id,
          inviteToken: invite.token,
          msUserId: invitee.msUserId!,
          email: invitee.email,
        }),
      ).rejects.toThrow('forced failure in addMember');

      // The user must not be half-joined...
      const [userRow] = await ctx.db.select().from(users).where(eq(users.id, invitee.id));
      expect(userRow.tenantId).toBeNull();

      expect(await ctx.db.select().from(teamMembers).where(eq(teamMembers.userId, invitee.id))).toHaveLength(0);

      // ...and the invite must still be usable.
      const refreshed = await ctx.app.get(InviteService).findByToken(invite.token);
      expect(refreshed?.status).toBe('pending');
    });

    it('joins the user and consumes the invite when every step succeeds', async () => {
      const tenant = await createTenant(ctx.db);
      const inviter = await createUser(ctx.db, tenant.id);
      const invitee = await createUser(ctx.db, null, { role: 'member' });

      const team = await ctx.app.get(TeamService).create(tenant.id, inviter.id, {
        name: 'Engineering',
        identifier: 'ENG',
      });

      const invite = await ctx.app.get(InviteService).create(tenant.id, inviter.id, {
        email: invitee.email,
        tenantRole: 'member',
        teamId: team.id,
      } as never);

      await acceptInvitation({
        tenantId: tenant.id,
        teamId: team.id,
        inviteToken: invite.token,
        msUserId: invitee.msUserId!,
        email: invitee.email,
      });

      const [userRow] = await ctx.db.select().from(users).where(eq(users.id, invitee.id));
      expect(userRow.tenantId).toBe(tenant.id);

      expect(await ctx.db.select().from(teamMembers).where(eq(teamMembers.userId, invitee.id))).toHaveLength(1);

      const refreshed = await ctx.app.get(InviteService).findByToken(invite.token);
      expect(refreshed?.status).toBe('accepted');
    });
  });
});
