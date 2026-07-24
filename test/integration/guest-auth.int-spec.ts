import './setup/env';

import request from 'supertest';
import { decode } from 'jsonwebtoken';
import { createHash } from 'crypto';
import { and, eq } from 'drizzle-orm';

import { MailerService } from '../../src/modules/mailer/mailer.service';
import { guestAuthTokens, workspaceMembers } from '../../src/schema';
import { createTenant, createUser } from './setup/factories';
import { body, createTestApp, truncateAll, type TestContext } from './setup/test-app';

/**
 * STORY-014 — guest passwordless magic-link auth. request-link never enumerates
 * users; verify issues a workspace-scoped JWT, is single-use and short-TTL.
 */
describe('STORY-014 guest passwordless auth', () => {
  let ctx: TestContext;
  let mailer: MailerService;
  let sendSpy: jest.SpyInstance;

  beforeAll(async () => {
    ctx = await createTestApp();
    mailer = ctx.app.get(MailerService);
  });

  afterAll(async () => {
    await ctx?.close();
  });

  beforeEach(async () => {
    await truncateAll(ctx.db);
    // Capture the emailed raw token instead of sending; that token is otherwise never exposed.
    sendSpy = jest.spyOn(mailer, 'sendGuestMagicLinkEmail').mockResolvedValue(undefined);
  });

  afterEach(() => sendSpy.mockRestore());

  async function guest(tenantId: string) {
    const user = await createUser(ctx.db, null, { role: 'member' });
    await ctx.db
      .insert(workspaceMembers)
      .values({ tenantId, userId: user.id, role: 'guest', status: 'active', joinedAt: new Date() });
    return user;
  }

  const requestLink = (email: string) => request(ctx.server).post('/auth/guest/request-link').send({ email });
  const verify = (token: string) => request(ctx.server).post('/auth/guest/verify').send({ token });

  // (email, rawToken, expiresAt)
  const callArgs = (i: number) => sendSpy.mock.calls[i] as [string, string, Date];

  function issuedToken(): string {
    expect(sendSpy).toHaveBeenCalledTimes(1);
    return callArgs(0)[1];
  }

  describe('POST /auth/guest/request-link', () => {
    it('emails a link to a known guest and returns 200', async () => {
      const tenant = await createTenant(ctx.db);
      const g = await guest(tenant.id);

      const res = await requestLink(g.email);
      expect(res.status).toBe(200);
      expect(sendSpy).toHaveBeenCalledTimes(1);
      expect(callArgs(0)[0]).toBe(g.email);
    });

    it('returns 200 without sending for an unknown email (no enumeration)', async () => {
      const res = await requestLink('nobody@example.test');
      expect(res.status).toBe(200);
      expect(sendSpy).not.toHaveBeenCalled();
    });

    it('returns 200 without sending for a non-guest user (no enumeration)', async () => {
      const tenant = await createTenant(ctx.db);
      const regular = await createUser(ctx.db, tenant.id, { role: 'member' });
      await ctx.db
        .insert(workspaceMembers)
        .values({ tenantId: tenant.id, userId: regular.id, role: 'member', status: 'active', joinedAt: new Date() });

      const res = await requestLink(regular.email);
      expect(res.status).toBe(200);
      expect(sendSpy).not.toHaveBeenCalled();
    });
  });

  describe('POST /auth/guest/verify', () => {
    it('issues a workspace-scoped guest JWT and consumes the token', async () => {
      const tenant = await createTenant(ctx.db);
      const g = await guest(tenant.id);
      await requestLink(g.email);
      const token = issuedToken();

      const res = await verify(token);
      expect(res.status).toBe(200);

      const data = body<{ accessToken: string; user: { tenantId: string; role: string } }>(res).data;
      const claims = decode(data.accessToken) as { tenantId: string; role: string; id: string };
      expect(claims.tenantId).toBe(tenant.id);
      expect(claims.role).toBe('guest');
      expect(data.user).toMatchObject({ tenantId: tenant.id, role: 'guest' });

      const [row] = await ctx.db.select().from(guestAuthTokens).where(eq(guestAuthTokens.userId, g.id));
      expect(row.consumedAt).not.toBeNull();
    });

    it('rejects a replayed (already-consumed) token', async () => {
      const tenant = await createTenant(ctx.db);
      const g = await guest(tenant.id);
      await requestLink(g.email);
      const token = issuedToken();

      expect((await verify(token)).status).toBe(200);
      const replay = await verify(token);
      expect(replay.status).toBe(401);
    });

    it('rejects an expired token', async () => {
      const tenant = await createTenant(ctx.db);
      const g = await guest(tenant.id);
      const raw = 'expired-raw-token';
      await ctx.db.insert(guestAuthTokens).values({
        userId: g.id,
        tenantId: tenant.id,
        tokenHash: createHash('sha256').update(raw).digest('hex'),
        expiresAt: new Date(Date.now() - 60_000),
      });

      expect((await verify(raw)).status).toBe(401);
    });

    it('rejects a token whose guest membership has been revoked', async () => {
      const tenant = await createTenant(ctx.db);
      const g = await guest(tenant.id);
      await requestLink(g.email);
      const token = issuedToken();

      // Revoke the guest membership before they verify.
      await ctx.db
        .update(workspaceMembers)
        .set({ status: 'removed', deletedAt: new Date() })
        .where(and(eq(workspaceMembers.userId, g.id), eq(workspaceMembers.tenantId, tenant.id)));

      const res = await verify(token);
      expect(res.status).toBe(401);
    });

    it('rejects a garbage token', async () => {
      expect((await verify('not-a-real-token')).status).toBe(401);
    });
  });
});
