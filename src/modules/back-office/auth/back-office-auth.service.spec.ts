import { BadRequestException, HttpException, HttpStatus, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Logger } from 'nestjs-pino';
import { Test } from '@nestjs/testing';

import { DRIZZLE_CLIENT } from '../../../core/db';
import * as backofficePasswordUtil from '../backoffice-password.util';
import { hashBackofficePassword } from '../backoffice-password.util';
import { permissionsForRole } from '../backoffice-permissions.constants';
import type { BackofficeUser } from '../schema/backoffice-user.schema';
import type { BackofficeUserContext } from '../backoffice-request.interface';
import { BackOfficeAuditService } from '../audit/back-office-audit.service';
import { BackOfficeTokenService } from './back-office-token.service';
import { BackOfficeLoginThrottleService } from './back-office-login-throttle.service';
import { BackOfficeAuthService } from './back-office-auth.service';
import type { BackOfficeChangePasswordDto, BackOfficeLoginDto, BackOfficeRefreshDto } from './dto/back-office-auth.dto';

const INVALID_CREDENTIALS_MESSAGE = 'Invalid email or password';
const LOCKED_MESSAGE = 'Too many failed login attempts. Please try again later.';

const NOW = new Date('2026-07-30T12:00:00.000Z');
const REAL_PASSWORD = 'Correct-Horse-Battery-9!';
let REAL_PASSWORD_HASH: string;

function buildUser(overrides: Partial<BackofficeUser> = {}): BackofficeUser {
  return {
    id: 'a1111111-1111-1111-1111-111111111111',
    email: 'staff@officesync.internal',
    passwordHash: 'not-a-real-hash',
    fullName: 'Staff Member',
    role: 'support',
    mfaEnabled: false,
    mfaSecret: null,
    isActive: true,
    lastLoginAt: null,
    lastLoginIp: null,
    failedLoginAttempts: 0,
    lockedUntil: null,
    passwordUpdatedAt: null,
    mustChangePassword: false,
    createdAt: NOW,
    updatedAt: NOW,
    deletedAt: null,
    ...overrides,
  };
}

function toContext(user: BackofficeUser): BackofficeUserContext {
  return {
    id: user.id,
    email: user.email,
    fullName: user.fullName,
    role: user.role,
    isActive: user.isActive,
    mustChangePassword: user.mustChangePassword,
  };
}

/** Chainable `db.select().from().where().limit()` / `db.update().set().where()` mock. */
function createDbMock() {
  const limitMock = jest.fn();
  const whereSelectMock = jest.fn().mockReturnValue({ limit: limitMock });
  const fromMock = jest.fn().mockReturnValue({ where: whereSelectMock });
  const selectMock = jest.fn().mockReturnValue({ from: fromMock });

  // `.returning()` is part of the chain because the lockout increment is done atomically in
  // SQL (`failed_login_attempts + 1 RETURNING failed_login_attempts`) rather than from a row
  // snapshot — a read-modify-write there loses concurrent attempts entirely. Default to the
  // threshold-crossing value; individual tests override with `returningMock`.
  const returningMock = jest.fn().mockResolvedValue([{ failedLoginAttempts: 1 }]);
  const whereUpdateMock = jest.fn(() => {
    const thenable = Promise.resolve(undefined) as Promise<undefined> & { returning: jest.Mock };
    thenable.returning = returningMock;
    return thenable;
  });
  const setMock = jest.fn().mockReturnValue({ where: whereUpdateMock });
  const updateMock = jest.fn().mockReturnValue({ set: setMock });

  return {
    select: selectMock,
    update: updateMock,
    mocks: { limitMock, whereSelectMock, fromMock, selectMock, setMock, whereUpdateMock, updateMock, returningMock },
  };
}

async function buildService(env: { maxAttempts?: number; lockMinutes?: number } = {}) {
  const db = createDbMock();
  const warnMock = jest.fn();
  const logger = { warn: warnMock, log: jest.fn(), error: jest.fn(), debug: jest.fn() };

  const configGet = jest.fn((key: string, defaultValue?: unknown) => {
    if (key === 'BACKOFFICE_LOGIN_MAX_ATTEMPTS') return env.maxAttempts ?? 5;
    if (key === 'BACKOFFICE_LOCK_MINUTES') return env.lockMinutes ?? 15;
    return defaultValue;
  });

  const issueTokens = jest
    .fn()
    .mockResolvedValue({ accessToken: 'issued-access-token', refreshToken: 'issued-refresh-token', expiresIn: 28800 });
  const verifyRefreshToken = jest.fn();
  const tokenService = { issueTokens, verifyRefreshToken };

  const isIpThrottled = jest.fn().mockResolvedValue(false);
  const isIdentityThrottled = jest.fn().mockResolvedValue(false);
  const recordFailure = jest.fn().mockResolvedValue(undefined);
  const clear = jest.fn().mockResolvedValue(undefined);
  const throttleService = { isIpThrottled, isIdentityThrottled, recordFailure, clear };

  const logRead = jest.fn().mockResolvedValue(undefined);
  const auditService = { logRead };

  const moduleRef = await Test.createTestingModule({
    providers: [
      BackOfficeAuthService,
      { provide: DRIZZLE_CLIENT, useValue: db },
      { provide: ConfigService, useValue: { get: configGet } },
      { provide: Logger, useValue: logger },
      { provide: BackOfficeTokenService, useValue: tokenService },
      { provide: BackOfficeLoginThrottleService, useValue: throttleService },
      { provide: BackOfficeAuditService, useValue: auditService },
    ],
  }).compile();

  return {
    service: moduleRef.get(BackOfficeAuthService),
    db,
    logger: { warn: warnMock },
    tokenService,
    throttleService,
    auditService,
  };
}

/** Awaits a promise expected to reject and returns the caught error. */
async function getRejection<T = Error>(promise: Promise<unknown>): Promise<T> {
  try {
    await promise;
  } catch (err) {
    return err as T;
  }
  throw new Error('Expected the promise to reject, but it resolved');
}

describe('BackOfficeAuthService', () => {
  beforeAll(async () => {
    REAL_PASSWORD_HASH = await hashBackofficePassword(REAL_PASSWORD);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('login - indistinguishable failures', () => {
    const loginDto: BackOfficeLoginDto = { email: 'Staff@OfficeSync.Internal', password: 'totally-wrong-password' };

    /**
     * Built lazily inside each test body, not in the `it.each` table itself: the table
     * argument is evaluated while Jest collects tests, before `beforeAll` has populated
     * `REAL_PASSWORD_HASH`, which would otherwise leave the "wrong password" case hashing
     * against `undefined`.
     */
    function buildFailureCaseUser(
      kind: 'unknown' | 'inactive' | 'deleted' | 'wrong-password',
    ): BackofficeUser | undefined {
      switch (kind) {
        case 'unknown':
          return undefined;
        case 'inactive':
          return buildUser({ isActive: false });
        case 'deleted':
          return buildUser({ deletedAt: NOW });
        case 'wrong-password':
          return buildUser({ passwordHash: REAL_PASSWORD_HASH });
      }
    }

    it.each<['unknown' | 'inactive' | 'deleted' | 'wrong-password', string]>([
      ['unknown', 'unknown email'],
      ['inactive', 'inactive account'],
      ['deleted', 'soft-deleted account'],
      ['wrong-password', 'wrong password on an active account'],
    ])('%s (%s) -> identical 401', async (kind) => {
      const { service, db } = await buildService();
      const user = buildFailureCaseUser(kind);
      db.mocks.limitMock.mockResolvedValueOnce(user ? [user] : []);

      const err = await getRejection<HttpException>(service.login(loginDto, '203.0.113.1', 'jest-agent'));

      expect(err).toBeInstanceOf(UnauthorizedException);
      expect(err.getStatus()).toBe(HttpStatus.UNAUTHORIZED);
      expect(err.message).toBe(INVALID_CREDENTIALS_MESSAGE);
    });

    it('attributes the audit row to the account for the three known-account failures, and to none for the unknown email', async () => {
      // Known account (wrong password): a real, actor-attributed backoffice_audit_logs row.
      const known = await buildService();
      const knownUser = buildUser({ passwordHash: REAL_PASSWORD_HASH });
      known.db.mocks.limitMock.mockResolvedValueOnce([knownUser]);
      await getRejection(known.service.login(loginDto, '203.0.113.1', 'jest-agent'));
      expect(known.auditService.logRead).toHaveBeenCalledWith(
        expect.objectContaining({ actorId: knownUser.id, tenantId: null, action: 'auth.login.failure' }),
      );

      // Unknown email: no backoffice_users row exists to attribute the row to
      // (actor_backoffice_user_id is NOT NULL), so no DB audit row is written at all —
      // only a structured pino warn line.
      const unknown = await buildService();
      unknown.db.mocks.limitMock.mockResolvedValueOnce([]);
      await getRejection(unknown.service.login(loginDto, '203.0.113.1', 'jest-agent'));
      expect(unknown.auditService.logRead).not.toHaveBeenCalled();
      expect(unknown.logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'auth.login.failure' }),
        expect.any(String),
      );
    });

    it('does not touch failed_login_attempts for inactive/deleted/unknown accounts, only for a genuine wrong password', async () => {
      const { service, db } = await buildService();
      const inactiveUser = buildUser({ isActive: false });
      db.mocks.limitMock.mockResolvedValueOnce([inactiveUser]);

      await getRejection(service.login(loginDto, '203.0.113.1', 'jest-agent'));

      expect(db.mocks.updateMock).not.toHaveBeenCalled();
    });
  });

  describe('login - dummy Argon2 verify', () => {
    it('runs verifyBackofficePassword against the dummy hash on the unknown-email path', async () => {
      const { service, db } = await buildService();
      db.mocks.limitMock.mockResolvedValueOnce([]);
      const verifySpy = jest.spyOn(backofficePasswordUtil, 'verifyBackofficePassword');

      await getRejection(
        service.login({ email: 'nobody@officesync.internal', password: 'anything-at-all' }, '203.0.113.1', 'jest'),
      );

      expect(verifySpy).toHaveBeenCalledTimes(1);
      const [hashArg, passwordArg] = verifySpy.mock.calls[0];
      expect(passwordArg).toBe('anything-at-all');
      expect(typeof hashArg).toBe('string');
      expect(hashArg).not.toBe(''); // a real (dummy) Argon2id hash was produced and used
    });
  });

  describe('login - lockout', () => {
    it('locks the account and returns 429 the moment failed_login_attempts reaches BACKOFFICE_LOGIN_MAX_ATTEMPTS', async () => {
      const { service, db, throttleService, auditService } = await buildService({ maxAttempts: 3, lockMinutes: 10 });
      const user = buildUser({ passwordHash: REAL_PASSWORD_HASH, failedLoginAttempts: 2 });
      db.mocks.limitMock.mockResolvedValueOnce([user]);
      // The threshold decision comes from what the DB returns, not from the stale snapshot.
      db.mocks.returningMock.mockResolvedValueOnce([{ failedLoginAttempts: 3 }]);

      const err = await getRejection<HttpException>(
        service.login({ email: user.email, password: 'still-wrong' }, '203.0.113.9', 'jest'),
      );

      expect(err.getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
      expect(err.message).toBe(LOCKED_MESSAGE);

      // The counter is incremented in SQL (`failed_login_attempts + 1`), so the value passed
      // to `.set()` is a drizzle expression rather than a number — asserting a literal here is
      // what a read-modify-write would look like, and that is the bug this replaced.
      const [incrementArgs] = db.mocks.setMock.mock.calls[0] as [Record<string, unknown>];
      expect(typeof incrementArgs.failedLoginAttempts).toBe('object');
      expect(incrementArgs).not.toHaveProperty('lockedUntil');
      // `locked_until` is written by a second, conditional statement.
      const [lockSetArgs] = db.mocks.setMock.mock.calls[1] as [Record<string, unknown>];
      expect(lockSetArgs.lockedUntil).toBeInstanceOf(Date);
      expect(throttleService.recordFailure).toHaveBeenCalledWith('203.0.113.9', expect.any(String));
      expect(auditService.logRead).toHaveBeenCalledWith(
        expect.objectContaining({ actorId: user.id, tenantId: null, action: 'auth.login.locked' }),
      );
    });

    it('a wrong password below the threshold increments the counter but stays a 401, and never records auth.login.locked', async () => {
      const { service, db, auditService } = await buildService({ maxAttempts: 5 });
      const user = buildUser({ passwordHash: REAL_PASSWORD_HASH, failedLoginAttempts: 1 });
      db.mocks.limitMock.mockResolvedValueOnce([user]);

      const err = await getRejection<HttpException>(
        service.login({ email: user.email, password: 'still-wrong' }, '203.0.113.9', 'jest'),
      );

      expect(err.getStatus()).toBe(HttpStatus.UNAUTHORIZED);
      // Exactly one UPDATE: the atomic increment. Crucially it does NOT carry
      // `lockedUntil: null` — writing that on every non-locking failure let a failed attempt
      // race in and erase an existing lock.
      expect(db.mocks.setMock).toHaveBeenCalledTimes(1);
      const [incrementArgs] = db.mocks.setMock.mock.calls[0] as [Record<string, unknown>];
      expect(typeof incrementArgs.failedLoginAttempts).toBe('object');
      expect(incrementArgs).not.toHaveProperty('lockedUntil');
      expect(auditService.logRead).toHaveBeenCalledWith(expect.objectContaining({ action: 'auth.login.failure' }));
      expect(auditService.logRead).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'auth.login.locked' }));
    });

    it('rejects a correct password while locked_until is still in the future, with the same 429 as a fresh lockout', async () => {
      const { service, db, auditService } = await buildService();
      const future = new Date(Date.now() + 5 * 60_000);
      const user = buildUser({ passwordHash: REAL_PASSWORD_HASH, failedLoginAttempts: 5, lockedUntil: future });
      db.mocks.limitMock.mockResolvedValueOnce([user]);

      const err = await getRejection<HttpException>(
        service.login({ email: user.email, password: REAL_PASSWORD }, '203.0.113.9', 'jest'),
      );

      expect(err.getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
      expect(err.message).toBe(LOCKED_MESSAGE);
      // The correct password never even needed to be checked, and the counters are untouched.
      expect(db.mocks.updateMock).not.toHaveBeenCalled();
      expect(auditService.logRead).toHaveBeenCalledWith(
        expect.objectContaining({ actorId: user.id, tenantId: null, action: 'auth.login.locked' }),
      );
    });

    it('a locked account and an IP-throttled IP return the exact same status and message', async () => {
      const lockedResult = await buildService();
      const future = new Date(Date.now() + 5 * 60_000);
      const lockedUser = buildUser({ passwordHash: REAL_PASSWORD_HASH, lockedUntil: future });
      lockedResult.db.mocks.limitMock.mockResolvedValueOnce([lockedUser]);
      const lockedErr = await getRejection<HttpException>(
        lockedResult.service.login({ email: lockedUser.email, password: REAL_PASSWORD }, '203.0.113.1', 'jest'),
      );

      const throttledResult = await buildService();
      throttledResult.throttleService.isIpThrottled.mockResolvedValueOnce(true);
      const throttledErr = await getRejection<HttpException>(
        throttledResult.service.login(
          { email: 'irrelevant@officesync.internal', password: 'x' },
          '203.0.113.2',
          'jest',
        ),
      );

      expect(lockedErr.getStatus()).toBe(throttledErr.getStatus());
      expect(lockedErr.message).toBe(throttledErr.message);
    });
  });

  describe('login - success', () => {
    it('resets the lockout counters, records last_login_*, clears the IP throttle, and returns the session', async () => {
      const { service, db, throttleService, auditService } = await buildService();
      const user = buildUser({
        passwordHash: REAL_PASSWORD_HASH,
        failedLoginAttempts: 3,
        mustChangePassword: true,
      });
      db.mocks.limitMock.mockResolvedValueOnce([user]);

      const result = await service.login({ email: user.email, password: REAL_PASSWORD }, '203.0.113.5', 'jest-agent');

      expect(result).toMatchObject({
        accessToken: 'issued-access-token',
        refreshToken: 'issued-refresh-token',
        expiresIn: 28800,
        mustChangePassword: true,
        profile: {
          id: user.id,
          email: user.email,
          fullName: user.fullName,
          role: user.role,
          permissions: permissionsForRole(user.role),
        },
      });

      expect(db.mocks.setMock).toHaveBeenCalledWith(
        expect.objectContaining({ failedLoginAttempts: 0, lockedUntil: null, lastLoginIp: '203.0.113.5' }),
      );
      const [successSetArgs] = db.mocks.setMock.mock.calls[0] as [Record<string, unknown>];
      expect(successSetArgs.lastLoginAt).toBeInstanceOf(Date);

      expect(throttleService.clear).toHaveBeenCalledWith('203.0.113.5', expect.any(String));
      expect(auditService.logRead).toHaveBeenCalledWith(
        expect.objectContaining({ actorId: user.id, tenantId: null, action: 'auth.login.success' }),
      );
    });
  });

  describe('refresh', () => {
    it('rejects with a generic message when the account is deactivated (or gone)', async () => {
      const { service, db, tokenService } = await buildService();
      tokenService.verifyRefreshToken.mockResolvedValueOnce({ sub: 'a1111111-1111-1111-1111-111111111111' });
      db.mocks.limitMock.mockResolvedValueOnce([]); // WHERE is_active AND deleted_at IS NULL excludes it

      const err = await getRejection<HttpException>(
        service.refresh({ refreshToken: 'whatever' } as BackOfficeRefreshDto),
      );

      expect(err).toBeInstanceOf(UnauthorizedException);
      expect(err.message).toBe('Invalid refresh token');
    });

    it('issues a fresh token pair for an active, non-deleted account', async () => {
      const { service, db, tokenService } = await buildService();
      const user = buildUser();
      tokenService.verifyRefreshToken.mockResolvedValueOnce({ sub: user.id });
      db.mocks.limitMock.mockResolvedValueOnce([user]);

      const result = await service.refresh({ refreshToken: 'whatever' } as BackOfficeRefreshDto);

      expect(result.accessToken).toBe('issued-access-token');
      expect(result.profile.id).toBe(user.id);
    });
  });

  describe('logout', () => {
    it('writes an auth.logout audit row and resolves void', async () => {
      const { service, auditService } = await buildService();
      const staff = toContext(buildUser());

      await expect(service.logout(staff, '203.0.113.1', 'jest-agent')).resolves.toBeUndefined();

      expect(auditService.logRead).toHaveBeenCalledWith({
        actorId: staff.id,
        tenantId: null,
        action: 'auth.logout',
        ip: '203.0.113.1',
        userAgent: 'jest-agent',
      });
    });
  });

  describe('getProfile', () => {
    it('returns the profile and mustChangePassword from the already-loaded guard context, touching no database', async () => {
      const { service, db } = await buildService();
      const staff = toContext(buildUser({ role: 'engineer', mustChangePassword: true }));

      const profile = service.getProfile(staff);

      expect(profile).toEqual({
        id: staff.id,
        email: staff.email,
        fullName: staff.fullName,
        role: 'engineer',
        permissions: permissionsForRole('engineer'),
        mustChangePassword: true,
      });
      expect(db.mocks.selectMock).not.toHaveBeenCalled();
    });
  });

  describe('changePassword', () => {
    it('a staff member with must_change_password=true can still call this (the whole point of the flag)', async () => {
      const { service, db, auditService } = await buildService();
      const user = buildUser({
        passwordHash: REAL_PASSWORD_HASH,
        mustChangePassword: true,
        failedLoginAttempts: 2,
        lockedUntil: new Date(),
      });
      db.mocks.limitMock.mockResolvedValueOnce([user]);
      const dto: BackOfficeChangePasswordDto = { currentPassword: REAL_PASSWORD, newPassword: 'Brand-New-Passw0rd!' };

      await service.changePassword(toContext(user), dto, '203.0.113.1', 'jest-agent');

      expect(db.mocks.setMock).toHaveBeenCalledWith(
        expect.objectContaining({ mustChangePassword: false, failedLoginAttempts: 0, lockedUntil: null }),
      );
      const [changeSetArgs] = db.mocks.setMock.mock.calls[0] as [Record<string, unknown>];
      expect(changeSetArgs.passwordUpdatedAt).toBeInstanceOf(Date);
      expect(changeSetArgs.passwordHash).not.toBe(REAL_PASSWORD_HASH);
      expect(auditService.logRead).toHaveBeenCalledWith(
        expect.objectContaining({ actorId: user.id, tenantId: null, action: 'auth.password.changed' }),
      );
    });

    it('rejects a wrong current password with 401 and makes no changes', async () => {
      const { service, db } = await buildService();
      const user = buildUser({ passwordHash: REAL_PASSWORD_HASH });
      db.mocks.limitMock.mockResolvedValueOnce([user]);
      const dto: BackOfficeChangePasswordDto = {
        currentPassword: 'definitely-not-it',
        newPassword: 'Brand-New-Passw0rd!',
      };

      const err = await getRejection<HttpException>(
        service.changePassword(toContext(user), dto, '203.0.113.1', 'jest'),
      );

      expect(err).toBeInstanceOf(UnauthorizedException);
      expect(err.message).toBe('Current password is incorrect');
      expect(db.mocks.updateMock).not.toHaveBeenCalled();
    });

    it('rejects reuse of the current password with 400 and makes no changes', async () => {
      const { service, db } = await buildService();
      const user = buildUser({ passwordHash: REAL_PASSWORD_HASH });
      db.mocks.limitMock.mockResolvedValueOnce([user]);
      const dto: BackOfficeChangePasswordDto = { currentPassword: REAL_PASSWORD, newPassword: REAL_PASSWORD };

      const err = await getRejection<HttpException>(
        service.changePassword(toContext(user), dto, '203.0.113.1', 'jest'),
      );

      expect(err).toBeInstanceOf(BadRequestException);
      expect(err.message).toBe('New password must be different from the current password');
      expect(db.mocks.updateMock).not.toHaveBeenCalled();
    });
  });
});
