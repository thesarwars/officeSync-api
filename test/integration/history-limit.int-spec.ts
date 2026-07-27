import './setup/env';

import { eq } from 'drizzle-orm';

import { ContentService } from '../../src/modules/content/content.service';
import { comments, subscriptions } from '../../src/schema';
import { createProject, createTenant, createUser, subscribeTenant } from './setup/factories';
import { createTestApp, truncateAll, type TestContext } from './setup/test-app';

/**
 * STORY-020 — history-limit query-time filter. Free (historyDays=90) hides
 * content older than 90 days from reads without deleting it; upgrading to a
 * plan with unlimited history restores it.
 */
describe('STORY-020 history limit', () => {
  let ctx: TestContext;
  let content: ContentService;

  beforeAll(async () => {
    ctx = await createTestApp();
    content = ctx.app.get(ContentService);
  });

  afterAll(async () => {
    await ctx?.close();
  });

  beforeEach(async () => {
    await truncateAll(ctx.db);
  });

  async function setup() {
    const tenant = await createTenant(ctx.db);
    const owner = await createUser(ctx.db, tenant.id, { role: 'owner' });
    const project = await createProject(ctx.db, { tenantId: tenant.id, createdBy: owner.id });

    const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000);
    // A recent comment (10 days) and an old one (120 days).
    const [recent] = await ctx.db
      .insert(comments)
      .values({
        entityType: 'project',
        entityId: project.id,
        authorId: owner.id,
        body: 'recent',
        createdAt: daysAgo(10),
      })
      .returning();
    const [old] = await ctx.db
      .insert(comments)
      .values({ entityType: 'project', entityId: project.id, authorId: owner.id, body: 'old', createdAt: daysAgo(120) })
      .returning();

    return { tenant, project, recent, old };
  }

  it('hides content older than the Free 90-day window', async () => {
    const { tenant, project, recent } = await setup();

    const visible = await content.getComments(tenant.id, 'project', project.id);
    expect(visible.map((c) => c.id)).toEqual([recent.id]); // the 120-day-old one is hidden
  });

  it('restores hidden content when upgraded to unlimited history (nothing deleted)', async () => {
    const { tenant, project, recent, old } = await setup();

    // On Free — old is hidden.
    expect((await content.getComments(tenant.id, 'project', project.id)).length).toBe(1);

    // Upgrade to Pro (historyDays = null).
    await subscribeTenant(ctx.db, tenant.id, 'pro');

    const all = await content.getComments(tenant.id, 'project', project.id);
    expect(all.map((c) => c.id).sort()).toEqual([recent.id, old.id].sort());
  });

  it('applies no cutoff for an unlimited plan', async () => {
    const { tenant, project } = await setup();
    await subscribeTenant(ctx.db, tenant.id, 'business'); // historyDays null

    expect((await content.getComments(tenant.id, 'project', project.id)).length).toBe(2);
    // sanity: the subscription is what makes it unlimited
    const [sub] = await ctx.db.select().from(subscriptions).where(eq(subscriptions.tenantId, tenant.id));
    expect(sub).toBeTruthy();
  });
});
