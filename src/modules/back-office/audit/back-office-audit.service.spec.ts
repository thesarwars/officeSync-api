import { Test } from '@nestjs/testing';
import { Logger } from 'nestjs-pino';

import { DRIZZLE_CLIENT } from '../../../core/db';
import { BackOfficeAuditService, type BackOfficeAuditEntry } from './back-office-audit.service';

describe('BackOfficeAuditService', () => {
  let service: BackOfficeAuditService;
  let valuesMock: jest.Mock;
  let insertMock: jest.Mock;
  let errorMock: jest.Mock;

  beforeEach(async () => {
    valuesMock = jest.fn().mockResolvedValue(undefined);
    insertMock = jest.fn().mockReturnValue({ values: valuesMock });
    errorMock = jest.fn();

    const db = { insert: insertMock };
    const logger = { error: errorMock, log: jest.fn(), warn: jest.fn(), debug: jest.fn() };

    const moduleRef = await Test.createTestingModule({
      providers: [
        BackOfficeAuditService,
        { provide: DRIZZLE_CLIENT, useValue: db },
        { provide: Logger, useValue: logger },
      ],
    }).compile();

    service = moduleRef.get(BackOfficeAuditService);
  });

  it('inserts a row with the given values, including tenantId: null for a cross-tenant read', async () => {
    const entry: BackOfficeAuditEntry = {
      actorId: 'actor-1',
      tenantId: null,
      action: 'billing.subscriptions.list',
      route: 'GET /back-office/billing/subscriptions',
      context: { resultCount: 12 },
      ip: '203.0.113.1',
      userAgent: 'jest-test-agent',
    };

    await service.logRead(entry);

    expect(insertMock).toHaveBeenCalledTimes(1);
    expect(valuesMock).toHaveBeenCalledWith({
      actorBackofficeUserId: 'actor-1',
      tenantId: null,
      action: 'billing.subscriptions.list',
      entityType: null,
      entityId: null,
      route: 'GET /back-office/billing/subscriptions',
      context: { resultCount: 12 },
      ip: '203.0.113.1',
      userAgent: 'jest-test-agent',
    });
    expect(errorMock).not.toHaveBeenCalled();
  });

  it('passes a specific tenantId through for an organization-scoped read', async () => {
    await service.logRead({
      actorId: 'actor-1',
      tenantId: 'tenant-42',
      action: 'billing.organization.read',
      entityType: 'tenant',
      entityId: 'tenant-42',
    });

    expect(valuesMock).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: 'tenant-42', entityType: 'tenant', entityId: 'tenant-42' }),
    );
  });

  it('swallows a rejecting insert, logs at error, and still resolves', async () => {
    const dbError = new Error('connection lost');
    valuesMock.mockRejectedValueOnce(dbError);

    const entry: BackOfficeAuditEntry = {
      actorId: 'actor-1',
      action: 'billing.organization.read',
      tenantId: 'tenant-42',
    };

    await expect(service.logRead(entry)).resolves.toBeUndefined();

    expect(errorMock).toHaveBeenCalledTimes(1);
    const [loggedPayload, loggedMessage] = errorMock.mock.calls[0] as [{ err: unknown; entry: unknown }, string];
    expect(loggedPayload.err).toBe(dbError);
    expect(loggedPayload.entry).toEqual(entry);
    expect(loggedMessage).toEqual(expect.stringContaining('audit log'));
  });
});
