import { Injectable, Inject } from '@nestjs/common';
import { Logger } from 'nestjs-pino';
import type { Request } from 'express';
import { DRIZZLE_CLIENT } from '../../../core/db';
import type { Database } from '../../../core/db';
import { backofficeAuditLogs } from '../schema/backoffice-audit-log.schema';

/**
 * One row written per staff read (EPIC-06, STORY-028).
 *
 * `tenantId` carries the meaning that makes this table exist instead of reusing
 * `audit_logs`: `audit_logs.user_id` and `audit_logs.tenant_id` are both NOT NULL, and
 * a staff actor has no `users` row (ADR-001) while a cross-tenant list read
 * (e.g. `GET /back-office/billing/subscriptions`) has no single tenant to attribute.
 * Here:
 * - `tenantId` omitted or `null` → a **cross-tenant** read (list/overview endpoints).
 * - `tenantId` set to a uuid → a **specific organization** was viewed (organization
 *   detail, invoices, activity timeline).
 */
export interface BackOfficeAuditEntry {
  actorId: string;
  tenantId?: string | null;
  action: string;
  entityType?: string | null;
  entityId?: string | null;
  route?: string | null;
  context?: Record<string, unknown> | null;
  ip?: string | null;
  userAgent?: string | null;
}

/**
 * Writes `backoffice_audit_logs` rows for every read a staff member performs in the
 * back office. See `BackOfficeAuditEntry` for why `tenantId` is nullable.
 */
@Injectable()
export class BackOfficeAuditService {
  constructor(
    @Inject(DRIZZLE_CLIENT) private readonly db: Database,
    private readonly logger: Logger,
  ) {}

  /**
   * Records a staff read. Never throws: a failed audit write must not turn a
   * successful staff-facing read into a 500. On failure, the entry metadata is
   * logged at `error` and the promise still resolves.
   */
  async logRead(entry: BackOfficeAuditEntry): Promise<void> {
    try {
      await this.db.insert(backofficeAuditLogs).values({
        actorBackofficeUserId: entry.actorId,
        tenantId: entry.tenantId ?? null,
        action: entry.action,
        entityType: entry.entityType ?? null,
        entityId: entry.entityId ?? null,
        route: entry.route ?? null,
        context: entry.context ?? null,
        ip: entry.ip ?? null,
        userAgent: entry.userAgent ?? null,
      });
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error({ err, entry }, 'Failed to write back-office audit log');
    }
  }

  /**
   * Pulls `ip`/`userAgent` off an Express request so controllers can build a
   * `BackOfficeAuditEntry` without repeating the same two lines.
   *
   * Deliberately uses `req.ip` alone and does **not** read `x-forwarded-for`. This table
   * exists for accountability, and the app does not set `trust proxy`, so any caller
   * could forge `X-Forwarded-For` and write an arbitrary actor IP into the audit trail.
   * When the API is fronted by a proxy, configure `trust proxy` in `main.ts` — Express
   * then resolves `req.ip` from the forwarded chain correctly, and only then.
   */
  static extractRequestMetadata(req: Request): { ip: string | null; userAgent: string | null } {
    return {
      ip: req.ip ?? null,
      userAgent: req.headers['user-agent'] ?? null,
    };
  }
}
