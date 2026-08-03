import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';

import {
  BACKOFFICE_ROLE_PERMISSIONS,
  type BackofficePermission,
} from '../../modules/back-office/backoffice-permissions.constants';
import type {
  BackofficeUserContext,
  RequestWithBackofficeUser,
} from '../../modules/back-office/backoffice-request.interface';
import type { BackofficeRole } from '../../modules/back-office/schema/backoffice-user.schema';
import { BackofficePermissionsGuard } from './backoffice-permissions.guard';

function staffWithRole(role: BackofficeRole): BackofficeUserContext {
  return {
    id: `staff-${role}`,
    email: `${role}@officesync.internal`,
    fullName: role,
    role,
    isActive: true,
    mustChangePassword: false,
  };
}

function createContext(backofficeUser?: BackofficeUserContext): ExecutionContext {
  const request = { backofficeUser } as unknown as RequestWithBackofficeUser;
  return {
    switchToHttp: () => ({
      getRequest: () => request,
      getResponse: () => ({}),
      getNext: () => ({}),
    }),
    getHandler: () => function handler() {},
    getClass: () => class Controller {},
  } as unknown as ExecutionContext;
}

async function buildGuard(requiredPermission: BackofficePermission | undefined) {
  const reflector = { getAllAndOverride: jest.fn().mockReturnValue(requiredPermission) };

  const moduleRef = await Test.createTestingModule({
    providers: [BackofficePermissionsGuard, { provide: Reflector, useValue: reflector }],
  }).compile();

  return { guard: moduleRef.get(BackofficePermissionsGuard), reflector };
}

describe('BackofficePermissionsGuard', () => {
  it('returns true when no @RequirePermission() metadata is declared, regardless of the caller', async () => {
    const { guard } = await buildGuard(undefined);

    expect(guard.canActivate(createContext(undefined))).toBe(true);
  });

  it.each(Object.entries(BACKOFFICE_ROLE_PERMISSIONS) as [BackofficeRole, readonly BackofficePermission[]][])(
    'allows %s through when its role holds the required permission',
    async (role, permissions) => {
      for (const permission of permissions) {
        const { guard } = await buildGuard(permission);

        expect(guard.canActivate(createContext(staffWithRole(role)))).toBe(true);
      }
    },
  );

  it('denies read_only the events.payload.read permission while allowing finance the same permission', async () => {
    const readOnlyGuard = await buildGuard('events.payload.read');
    expect(() => readOnlyGuard.guard.canActivate(createContext(staffWithRole('read_only')))).toThrow(
      ForbiddenException,
    );

    const financeGuard = await buildGuard('events.payload.read');
    expect(financeGuard.guard.canActivate(createContext(staffWithRole('finance')))).toBe(true);
  });

  it('denies with 403 when request.backofficeUser is missing entirely (deny by default)', async () => {
    const { guard } = await buildGuard('billing.read');

    expect(() => guard.canActivate(createContext(undefined))).toThrow(ForbiddenException);
  });

  it('produces a denial message that names no permission', async () => {
    const { guard } = await buildGuard('staff.manage');
    const context = createContext(staffWithRole('read_only'));

    let thrown: unknown;
    try {
      guard.canActivate(context);
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(ForbiddenException);
    const message = thrown instanceof ForbiddenException ? thrown.message : '';
    expect(message).toBe('Back-office access required');
    expect(message).not.toContain('staff.manage');
    expect(message).not.toMatch(/\./); // no dotted permission name (e.g. "events.payload.read") leaked
  });
});
