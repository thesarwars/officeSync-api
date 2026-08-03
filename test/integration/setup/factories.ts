/**
 * Row factories for integration tests.
 *
 * These insert directly with drizzle rather than going through the services, so
 * a test can set up a fixture without depending on the code path it is about to
 * exercise. Every factory returns the inserted row.
 */
import { randomUUID } from 'crypto';
import { eq } from 'drizzle-orm';

import type { Database } from '../../../src/core/db';
import {
  comments,
  files,
  invoices,
  notes,
  plans,
  projectLabels,
  projectLabelToggles,
  projects,
  projectUpdates,
  projectUpdateTypes,
  subscriptions,
  taskLabels,
  taskLabelToggles,
  tasks,
  tenants,
  users,
  workspaceMembers,
} from '../../../src/schema';
import { seedPlans } from '../../../scripts/seed-plans';
import type { TestUserPayload } from './test-app';

/** Monotonic suffix so unique columns (email, ms_user_id) never collide. */
let seq = 0;
const uniq = (prefix: string): string => `${prefix}-${++seq}-${randomUUID().slice(0, 8)}`;

type Insert<T extends { $inferInsert: unknown }> = T['$inferInsert'];

/**
 * Put a tenant on a plan (EPIC-03). Seeds the four plans (idempotent) and
 * inserts an active subscription for `code` (default 'pro', which enables guests
 * and the paid features). Without a subscription a workspace resolves to Free.
 */
export async function subscribeTenant(db: Database, tenantId: string, code: string = 'pro') {
  await seedPlans(db);
  const [plan] = await db.select().from(plans).where(eq(plans.code, code));
  const [row] = await db
    .insert(subscriptions)
    .values({ tenantId, planId: plan.id, status: 'active' })
    .onConflictDoUpdate({ target: subscriptions.tenantId, set: { planId: plan.id, status: 'active', deletedAt: null } })
    .returning();
  return row;
}

export async function createTenant(db: Database, overrides: Partial<Insert<typeof tenants>> = {}) {
  const [row] = await db
    .insert(tenants)
    .values({ name: uniq('Tenant'), status: 'active', onboarded: true, ...overrides })
    .returning();
  return row;
}

export async function createUser(db: Database, tenantId: string | null, overrides: Partial<Insert<typeof users>> = {}) {
  const [row] = await db
    .insert(users)
    .values({
      tenantId,
      msUserId: uniq('ms'),
      email: `${uniq('user')}@example.test`,
      displayName: 'Test User',
      role: 'owner',
      ...overrides,
    })
    .returning();
  return row;
}

/**
 * A tenant plus a user in it — the usual starting point for a tenancy test. The user is registered
 * as an active workspace member (mirroring the real world post-backfill), so TenantGuard's
 * active-membership check passes.
 */
export async function createTenantWithUser(db: Database, overrides: Partial<Insert<typeof users>> = {}) {
  const tenant = await createTenant(db);
  const user = await createUser(db, tenant.id, overrides);
  await db.insert(workspaceMembers).values({
    tenantId: tenant.id,
    userId: user.id,
    role: user.role,
    status: 'active',
    joinedAt: new Date(),
  });
  return { tenant, user, auth: toPayload(user) };
}

/** Narrows a users row to the JWT payload shape accessTokenFor expects. */
export function toPayload(user: {
  id: string;
  tenantId: string | null;
  email: string;
  displayName: string;
  role: string;
  msUserId: string | null;
}): TestUserPayload {
  return {
    id: user.id,
    tenantId: user.tenantId,
    email: user.email,
    displayName: user.displayName,
    role: user.role,
    msUserId: user.msUserId,
  };
}

export async function createProject(
  db: Database,
  args: { tenantId: string; createdBy: string },
  overrides: Partial<Insert<typeof projects>> = {},
) {
  const [row] = await db
    .insert(projects)
    .values({
      tenantId: args.tenantId,
      createdBy: args.createdBy,
      name: uniq('Project'),
      identifier: uniq('P').toUpperCase().slice(0, 12),
      ...overrides,
    })
    .returning();
  return row;
}

export async function createTask(
  db: Database,
  args: { tenantId: string; createdBy: string; projectId?: string | null },
  overrides: Partial<Insert<typeof tasks>> = {},
) {
  const [row] = await db
    .insert(tasks)
    .values({
      tenantId: args.tenantId,
      createdBy: args.createdBy,
      projectId: args.projectId ?? null,
      name: uniq('Task'),
      taskIdentifier: uniq('T').toUpperCase(),
      ...overrides,
    })
    .returning();
  return row;
}

export async function createComment(
  db: Database,
  args: { entityType: 'project' | 'task'; entityId: string; authorId: string },
  overrides: Partial<Insert<typeof comments>> = {},
) {
  const [row] = await db
    .insert(comments)
    .values({ ...args, body: uniq('comment body'), ...overrides })
    .returning();
  return row;
}

export async function createNote(
  db: Database,
  args: { entityType: 'project' | 'task'; entityId: string; authorId: string },
  overrides: Partial<Insert<typeof notes>> = {},
) {
  const [row] = await db
    .insert(notes)
    .values({ ...args, body: uniq('note body'), ...overrides })
    .returning();
  return row;
}

export async function createFile(
  db: Database,
  args: {
    tenantId: string;
    uploaderId: string;
    projectId?: string | null;
    taskId?: string | null;
    source: 'project' | 'task' | 'chat' | 'project_update' | 'other';
  },
  overrides: Partial<Insert<typeof files>> = {},
) {
  const key = uniq('uploads/file');
  const [row] = await db
    .insert(files)
    .values({
      tenantId: args.tenantId,
      uploaderId: args.uploaderId,
      projectId: args.projectId ?? null,
      taskId: args.taskId ?? null,
      source: args.source,
      originalName: 'file.txt',
      url: `http://localhost:4000/${key}`,
      key,
      bucket: 'test',
      sizeBytes: 12,
      mimeType: 'text/plain',
      ...overrides,
    })
    .returning();
  return row;
}

export async function createProjectLabel(
  db: Database,
  tenantId: string,
  overrides: Partial<Insert<typeof projectLabels>> = {},
) {
  const [row] = await db
    .insert(projectLabels)
    .values({ tenantId, name: uniq('Label'), color: '#22c55e', ...overrides })
    .returning();
  return row;
}

export async function createTaskLabel(
  db: Database,
  tenantId: string,
  overrides: Partial<Insert<typeof taskLabels>> = {},
) {
  const [row] = await db
    .insert(taskLabels)
    .values({ tenantId, name: uniq('Label'), color: '#22c55e', ...overrides })
    .returning();
  return row;
}

export async function createProjectLabelToggle(
  db: Database,
  args: { projectId: string; labelId: string; activatedBy: string },
  overrides: Partial<Insert<typeof projectLabelToggles>> = {},
) {
  const [row] = await db
    .insert(projectLabelToggles)
    .values({ ...args, isActive: true, ...overrides })
    .returning();
  return row;
}

export async function createTaskLabelToggle(
  db: Database,
  args: { taskId: string; labelId: string; activatedBy: string },
  overrides: Partial<Insert<typeof taskLabelToggles>> = {},
) {
  const [row] = await db
    .insert(taskLabelToggles)
    .values({ ...args, isActive: true, ...overrides })
    .returning();
  return row;
}

export async function createProjectUpdateType(
  db: Database,
  tenantId: string,
  overrides: Partial<Insert<typeof projectUpdateTypes>> = {},
) {
  const [row] = await db
    .insert(projectUpdateTypes)
    .values({ tenantId, name: uniq('Status'), color: '#4f46e5', ...overrides })
    .returning();
  return row;
}

export async function createProjectUpdate(
  db: Database,
  args: { projectId: string; updateTypeId: string; authorId: string },
  overrides: Partial<Insert<typeof projectUpdates>> = {},
) {
  const [row] = await db
    .insert(projectUpdates)
    .values({ ...args, body: uniq('update body'), ...overrides })
    .returning();
  return row;
}

/** EPIC-04 (STORY-025): a billing invoice row for a tenant. */
export async function createInvoice(db: Database, tenantId: string, overrides: Partial<Insert<typeof invoices>> = {}) {
  const [row] = await db
    .insert(invoices)
    .values({
      tenantId,
      stripeInvoiceId: uniq('in'),
      amountDue: 1000,
      amountPaid: 1000,
      currency: 'USD',
      status: 'paid',
      ...overrides,
    })
    .returning();
  return row;
}
