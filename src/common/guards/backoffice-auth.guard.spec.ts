import { ExecutionContext, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';

import { DRIZZLE_CLIENT } from '../../core/db';
import type {
  BackofficeUserContext,
  RequestWithBackofficeUser,
} from '../../modules/back-office/backoffice-request.interface';
import { BackofficeAuthGuard } from './backoffice-auth.guard';

const SECRET = 'test-backoffice-jwt-secret';

const activeStaff: BackofficeUserContext = {
  // A real uuid: the guard rejects a non-uuid `sub` before it reaches the query, so a
  // placeholder id here would make every happy-path test a 401 for the wrong reason.
  id: '3f2b8c4e-1d5a-4b7e-9c26-8a1f0d3e5b74',
  email: 'staff@officesync.internal',
  fullName: 'Staff One',
  role: 'support',
  isActive: true,
  mustChangePassword: false,
};

/**
 * Minimal chainable stand-in for `db.select({...}).from(backofficeUsers).where(...).limit(1)`,
 * the only query the guard makes. `limitImpl` controls what each `limit()` call resolves to, so a
 * single mock can simulate the row disappearing between two calls (deactivation mid-session).
 */
function createDb(limitImpl: () => Promise<BackofficeUserContext[]>) {
  const limit = jest.fn(limitImpl);
  const where = jest.fn().mockReturnValue({ limit });
  const from = jest.fn().mockReturnValue({ where });
  const select = jest.fn().mockReturnValue({ from });
  return { select, from, where, limit };
}

async function buildGuard(db: ReturnType<typeof createDb>) {
  const jwtService = { verifyAsync: jest.fn() };
  const configService = { get: jest.fn().mockReturnValue(SECRET) };

  const moduleRef = await Test.createTestingModule({
    providers: [
      BackofficeAuthGuard,
      { provide: JwtService, useValue: jwtService },
      { provide: ConfigService, useValue: configService },
      { provide: DRIZZLE_CLIENT, useValue: db },
    ],
  }).compile();

  return { guard: moduleRef.get(BackofficeAuthGuard), jwtService, configService };
}

function buildGuardWithRows(rows: BackofficeUserContext[]) {
  return buildGuard(createDb(() => Promise.resolve(rows)));
}

function createContext(request: RequestWithBackofficeUser): ExecutionContext {
  return {
    switchToHttp: () => ({
      getRequest: () => request,
      getResponse: () => ({}),
      getNext: () => ({}),
    }),
  } as unknown as ExecutionContext;
}

function requestWithAuthHeader(authorization?: string): RequestWithBackofficeUser {
  return { headers: authorization ? { authorization } : {} } as unknown as RequestWithBackofficeUser;
}

describe('BackofficeAuthGuard', () => {
  it('accepts a valid backoffice token for an active staff row and attaches it to the request', async () => {
    const { guard, jwtService } = await buildGuardWithRows([activeStaff]);
    jwtService.verifyAsync.mockResolvedValue({ sub: activeStaff.id, typ: 'backoffice' });

    const request = requestWithAuthHeader('Bearer valid-token');

    await expect(guard.canActivate(createContext(request))).resolves.toBe(true);
    expect(request.backofficeUser).toEqual(activeStaff);
  });

  it('rejects with 401 when there is no Authorization header', async () => {
    const { guard, jwtService } = await buildGuardWithRows([activeStaff]);
    const request = requestWithAuthHeader();

    await expect(guard.canActivate(createContext(request))).rejects.toThrow(UnauthorizedException);
    expect(jwtService.verifyAsync).not.toHaveBeenCalled();
  });

  it('rejects with 401 for a malformed Authorization header (wrong scheme / no token)', async () => {
    const { guard, jwtService } = await buildGuardWithRows([activeStaff]);

    await expect(guard.canActivate(createContext(requestWithAuthHeader('Token abc123')))).rejects.toThrow(
      UnauthorizedException,
    );
    await expect(guard.canActivate(createContext(requestWithAuthHeader('Bearer')))).rejects.toThrow(
      UnauthorizedException,
    );
    expect(jwtService.verifyAsync).not.toHaveBeenCalled();
  });

  it('rejects with 401 when signature verification fails', async () => {
    const { guard, jwtService } = await buildGuardWithRows([activeStaff]);
    jwtService.verifyAsync.mockRejectedValue(new Error('invalid signature'));

    await expect(guard.canActivate(createContext(requestWithAuthHeader('Bearer bad-token')))).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('rejects with 401 when the token verifies but carries no typ claim (the customer-JWT case)', async () => {
    const { guard, jwtService } = await buildGuardWithRows([activeStaff]);
    // A real customer JWT is signed with JWT_SECRET, not BACKOFFICE_JWT_SECRET, so it would
    // already fail signature verification above. This proves the belt-and-braces `typ` check
    // independently, for any payload that verifies but simply lacks the claim.
    jwtService.verifyAsync.mockResolvedValue({ sub: activeStaff.id });

    await expect(guard.canActivate(createContext(requestWithAuthHeader('Bearer customer-token')))).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('rejects with 401 when typ is present but not "backoffice"', async () => {
    const { guard, jwtService } = await buildGuardWithRows([activeStaff]);
    jwtService.verifyAsync.mockResolvedValue({ sub: activeStaff.id, typ: 'customer' });

    await expect(guard.canActivate(createContext(requestWithAuthHeader('Bearer customer-token')))).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('rejects with 403 when the token is valid but the staff row is inactive (excluded by the WHERE clause)', async () => {
    const { guard, jwtService } = await buildGuardWithRows([]);
    jwtService.verifyAsync.mockResolvedValue({ sub: activeStaff.id, typ: 'backoffice' });

    await expect(guard.canActivate(createContext(requestWithAuthHeader('Bearer valid-token')))).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('rejects with 403 when the token is valid but no staff row matches sub (soft-deleted or unknown)', async () => {
    const { guard, jwtService } = await buildGuardWithRows([]);
    jwtService.verifyAsync.mockResolvedValue({ sub: 'b71e9d02-4c6f-4a18-8e35-2d90c7f14a6b', typ: 'backoffice' });

    await expect(guard.canActivate(createContext(requestWithAuthHeader('Bearer valid-token')))).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('revokes access on the very next call once a still-valid token belongs to a deactivated staff row', async () => {
    let call = 0;
    const responses: BackofficeUserContext[][] = [[activeStaff], []];
    const db = createDb(() => Promise.resolve(responses[call++]));
    const { guard, jwtService } = await buildGuard(db);
    jwtService.verifyAsync.mockResolvedValue({ sub: activeStaff.id, typ: 'backoffice' });

    const request = requestWithAuthHeader('Bearer still-cryptographically-valid-token');

    await expect(guard.canActivate(createContext(request))).resolves.toBe(true);
    await expect(guard.canActivate(createContext(request))).rejects.toThrow(ForbiddenException);
  });

  it('verifies the token against the exact configured secret, pinned to HS256 only (proves no algorithm confusion)', async () => {
    const { guard, jwtService, configService } = await buildGuardWithRows([activeStaff]);
    jwtService.verifyAsync.mockResolvedValue({ sub: activeStaff.id, typ: 'backoffice' });

    const request = requestWithAuthHeader('Bearer some-signed-token');
    await guard.canActivate(createContext(request));

    // Not just "was called": the exact token, the exact configured secret (never undefined,
    // never some other value), and algorithms pinned to ['HS256'] only — no 'none', no RS256.
    expect(jwtService.verifyAsync).toHaveBeenCalledWith('some-signed-token', {
      secret: SECRET,
      algorithms: ['HS256'],
    });
    expect(jwtService.verifyAsync).toHaveBeenCalledTimes(1);
    expect(configService.get).toHaveBeenCalledWith('BACKOFFICE_JWT_SECRET');
  });

  it('accepts an active staff row whose must_change_password flag is set — the guard is pure authority and does not enforce it', async () => {
    const staffMustChange: BackofficeUserContext = { ...activeStaff, mustChangePassword: true };
    const { guard, jwtService } = await buildGuardWithRows([staffMustChange]);
    jwtService.verifyAsync.mockResolvedValue({ sub: staffMustChange.id, typ: 'backoffice' });

    const request = requestWithAuthHeader('Bearer valid-token');

    await expect(guard.canActivate(createContext(request))).resolves.toBe(true);
    expect(request.backofficeUser).toEqual(staffMustChange);
    expect(request.backofficeUser?.mustChangePassword).toBe(true);
  });

  it('never places passwordHash or mfaSecret on the request', async () => {
    const { guard, jwtService } = await buildGuardWithRows([activeStaff]);
    jwtService.verifyAsync.mockResolvedValue({ sub: activeStaff.id, typ: 'backoffice' });

    const request = requestWithAuthHeader('Bearer valid-token');
    await guard.canActivate(createContext(request));

    const staff = request.backofficeUser;
    if (!staff) {
      throw new Error('expected backofficeUser to be attached to the request');
    }

    expect(Object.keys(staff).sort()).toEqual(
      ['email', 'fullName', 'id', 'isActive', 'mustChangePassword', 'role'].sort(),
    );
    expect(staff).not.toHaveProperty('passwordHash');
    expect(staff).not.toHaveProperty('mfaSecret');
  });
});
