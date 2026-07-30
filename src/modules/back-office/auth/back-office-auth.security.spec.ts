import { HttpException, HttpStatus, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Logger } from 'nestjs-pino';
import { Test } from '@nestjs/testing';
import type Redis from 'ioredis';

import { DRIZZLE_CLIENT } from '../../../core/db';
import { REDIS_CONNECTION } from '../../../core/queue/queue.module';
import * as backofficePasswordUtil from '../backoffice-password.util';
import { hashBackofficePassword } from '../backoffice-password.util';
import type { BackofficeUser } from '../schema/backoffice-user.schema';
import type { BackofficeUserContext } from '../backoffice-request.interface';
import { BackOfficeAuditService } from '../audit/back-office-audit.service';
import { BackOfficeTokenService } from './back-office-token.service';
import { BackOfficeLoginThrottleService } from './back-office-login-throttle.service';
import { BackOfficeAuthService } from './back-office-auth.service';
import type { BackOfficeRefreshDto } from './dto/back-office-auth.dto';

/**
 * Hardening tests for the security-critical edges of {@link BackOfficeAuthService} and
 * {@link BackOfficeLoginThrottleService} together: the timing defence is genuinely
 * exercised (not just present in the source), the dummy hash is computed once, no
 * response or exception ever carries secret material, the two 429 paths are truly
 * indistinguishable, and a Redis outage degrades the throttle without breaking login.
 *
 * `BackOfficeAuthService`'s own behavioural spec (indistinguishable failures, lockout
 * thresholds, success/refresh/logout/profile/change-password) lives in
 * `back-office-auth.service.spec.ts`; this file is additive, not a duplicate.
 */

const INVALID_CREDENTIALS_MESSAGE = 'Invalid email or password';
const LOCKED_MESSAGE = 'Too many failed login attempts. Please try again later.';

const NOW = new Date('2026-07-30T12:00:00.000Z');
const REAL_PASSWORD = 'Correct-Horse-Battery-9!';
const MFA_SECRET = 'JBSWY3DPEHPK3PXP-super-secret-totp-seed';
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

/** Same shape as `back-office-auth.service.spec.ts`'s `buildService`: fake throttle/token/audit collaborators. */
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

/**
 * A Redis stand-in whose every command rejects, for proving the throttle degrades open.
 * Returns the plain per-command `jest.Mock`s alongside the `Redis`-shaped value handed to
 * DI, so assertions read from local `jest.Mock` variables rather than a property access
 * on a `Redis`-typed object (which `@typescript-eslint/unbound-method` flags).
 */
function createRejectingRedis(): {
  redis: Redis;
  calls: { get: jest.Mock; multi: jest.Mock; incr: jest.Mock; expire: jest.Mock; exec: jest.Mock; del: jest.Mock };
} {
  const incr = jest.fn();
  const expire = jest.fn();
  const exec = jest.fn().mockRejectedValue(new Error('ECONNREFUSED'));
  // The counter increment is one MULTI (INCR + EXPIRE ... NX), not two loose commands: two
  // commands can leave a key with no TTL, after which that IP is throttled permanently.
  const multi = jest.fn(() => {
    const chain = { incr, expire, exec };
    incr.mockReturnValue(chain);
    expire.mockReturnValue(chain);
    return chain;
  });
  const calls = {
    get: jest.fn().mockRejectedValue(new Error('ECONNREFUSED')),
    multi,
    incr,
    expire,
    exec,
    del: jest.fn().mockRejectedValue(new Error('ECONNREFUSED')),
  };
  return { redis: calls as unknown as Redis, calls };
}

/**
 * Wires the *real* `BackOfficeLoginThrottleService` (not a fake) to a Redis client that
 * rejects on every command, so a Redis outage's effect on `login()` is proven through
 * the real degrade-open code path rather than assumed.
 */
async function buildServiceWithRealThrottle(env: { maxAttempts?: number; lockMinutes?: number } = {}) {
  const db = createDbMock();
  const logger = { warn: jest.fn(), log: jest.fn(), error: jest.fn(), debug: jest.fn() };

  const configGet = jest.fn((key: string, defaultValue?: unknown) => {
    if (key === 'BACKOFFICE_LOGIN_MAX_ATTEMPTS') return env.maxAttempts ?? 5;
    if (key === 'BACKOFFICE_LOCK_MINUTES') return env.lockMinutes ?? 15;
    return defaultValue;
  });

  const issueTokens = jest
    .fn()
    .mockResolvedValue({ accessToken: 'issued-access-token', refreshToken: 'issued-refresh-token', expiresIn: 28800 });
  const tokenService = { issueTokens, verifyRefreshToken: jest.fn() };

  const logRead = jest.fn().mockResolvedValue(undefined);
  const auditService = { logRead };

  const { redis, calls: redisCalls } = createRejectingRedis();

  const moduleRef = await Test.createTestingModule({
    providers: [
      BackOfficeAuthService,
      BackOfficeLoginThrottleService,
      { provide: DRIZZLE_CLIENT, useValue: db },
      { provide: ConfigService, useValue: { get: configGet } },
      { provide: Logger, useValue: logger },
      { provide: BackOfficeTokenService, useValue: tokenService },
      { provide: BackOfficeAuditService, useValue: auditService },
      { provide: REDIS_CONNECTION, useValue: redis },
    ],
  }).compile();

  return {
    service: moduleRef.get(BackOfficeAuthService),
    db,
    auditService,
    redisCalls,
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

/** Every substring that must never appear in a serialized response body or exception. */
function forbiddenSecretHits(value: unknown): string[] {
  const serialized = JSON.stringify(value) ?? '';
  const forbidden = [REAL_PASSWORD, 'passwordHash', 'password_hash', 'mfaSecret', '$argon2'];
  return forbidden.filter((term) => serialized.includes(term));
}

describe('BackOfficeAuthService security hardening', () => {
  beforeAll(async () => {
    REAL_PASSWORD_HASH = await hashBackofficePassword(REAL_PASSWORD);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('the dummy Argon2 verify actually runs on every unusable-account path (not only wrong password)', () => {
    it.each<['inactive' | 'deleted', () => BackofficeUser]>([
      ['inactive', () => buildUser({ isActive: false, passwordHash: 'FAKE-ROW-HASH-inactive', mfaSecret: MFA_SECRET })],
      ['deleted', () => buildUser({ deletedAt: NOW, passwordHash: 'FAKE-ROW-HASH-deleted', mfaSecret: MFA_SECRET })],
    ])(
      '%s account: verifyBackofficePassword is called exactly once, against a real Argon2id dummy hash, never the row hash',
      async (_kind, makeUser) => {
        const { service, db } = await buildService();
        const user = makeUser();
        db.mocks.limitMock.mockResolvedValueOnce([user]);
        const verifySpy = jest.spyOn(backofficePasswordUtil, 'verifyBackofficePassword');

        await getRejection(service.login({ email: user.email, password: 'irrelevant-password' }, '2.2.2.2', 'jest'));

        // If the dummy verify were removed (e.g. short-circuiting straight to the 401 for an
        // unusable row) this call simply would not happen, and this assertion would fail.
        expect(verifySpy).toHaveBeenCalledTimes(1);
        const [hashArg, passwordArg] = verifySpy.mock.calls[0];
        expect(passwordArg).toBe('irrelevant-password');
        expect(hashArg).not.toBe(user.passwordHash);
        expect(hashArg).toMatch(/^\$argon2/);
      },
    );

    it('unknown email: verifyBackofficePassword is also called exactly once, against a real Argon2id dummy hash', async () => {
      const { service, db } = await buildService();
      db.mocks.limitMock.mockResolvedValueOnce([]);
      const verifySpy = jest.spyOn(backofficePasswordUtil, 'verifyBackofficePassword');

      await getRejection(
        service.login({ email: 'nobody@officesync.internal', password: 'irrelevant-password' }, '2.2.2.2', 'jest'),
      );

      expect(verifySpy).toHaveBeenCalledTimes(1);
      const [hashArg] = verifySpy.mock.calls[0];
      expect(hashArg).toMatch(/^\$argon2/);
    });
  });

  describe('the dummy hash is computed once, never per request', () => {
    it('does not call hashBackofficePassword again for further failed logins once the cache is warm', async () => {
      // Warm the module-level cache first, regardless of whether an earlier test in this
      // file already did — this test only cares about behaviour *after* it is warm.
      const warmup = await buildService();
      warmup.db.mocks.limitMock.mockResolvedValueOnce([]);
      await getRejection(
        warmup.service.login({ email: 'warmup@officesync.internal', password: 'x' }, '9.9.9.9', 'jest'),
      );

      const hashSpy = jest.spyOn(backofficePasswordUtil, 'hashBackofficePassword');

      const unknown = await buildService();
      unknown.db.mocks.limitMock.mockResolvedValueOnce([]);
      await getRejection(
        unknown.service.login({ email: 'nobody2@officesync.internal', password: 'x' }, '1.1.1.1', 'jest'),
      );

      const inactive = await buildService();
      inactive.db.mocks.limitMock.mockResolvedValueOnce([buildUser({ isActive: false })]);
      await getRejection(
        inactive.service.login({ email: 'inactive@officesync.internal', password: 'x' }, '1.1.1.2', 'jest'),
      );

      const deleted = await buildService();
      deleted.db.mocks.limitMock.mockResolvedValueOnce([buildUser({ deletedAt: NOW })]);
      await getRejection(
        deleted.service.login({ email: 'deleted@officesync.internal', password: 'x' }, '1.1.1.3', 'jest'),
      );

      expect(hashSpy).not.toHaveBeenCalled();
    });
  });

  describe('no secret material ever appears in a response body or a thrown exception', () => {
    it('a successful login response', async () => {
      const { service, db } = await buildService();
      const user = buildUser({ passwordHash: REAL_PASSWORD_HASH, mfaSecret: MFA_SECRET });
      db.mocks.limitMock.mockResolvedValueOnce([user]);

      const result = await service.login({ email: user.email, password: REAL_PASSWORD }, '203.0.113.5', 'jest-agent');

      expect(forbiddenSecretHits(result)).toEqual([]);
    });

    it.each<['unknown' | 'inactive' | 'deleted' | 'wrong-password', () => BackofficeUser | undefined]>([
      ['unknown', () => undefined],
      ['inactive', () => buildUser({ isActive: false, mfaSecret: MFA_SECRET })],
      ['deleted', () => buildUser({ deletedAt: NOW, mfaSecret: MFA_SECRET })],
      ['wrong-password', () => buildUser({ passwordHash: REAL_PASSWORD_HASH, mfaSecret: MFA_SECRET })],
    ])('the %s login-failure exception', async (_kind, makeUser) => {
      const { service, db } = await buildService();
      const user = makeUser();
      db.mocks.limitMock.mockResolvedValueOnce(user ? [user] : []);

      const err = await getRejection(
        service.login(
          { email: user?.email ?? 'nobody@officesync.internal', password: 'totally-wrong' },
          '203.0.113.5',
          'jest-agent',
        ),
      );

      expect(forbiddenSecretHits(err)).toEqual([]);
    });

    it('the account-locked (429) exception', async () => {
      const { service, db } = await buildService();
      const future = new Date(Date.now() + 5 * 60_000);
      const user = buildUser({ passwordHash: REAL_PASSWORD_HASH, lockedUntil: future, mfaSecret: MFA_SECRET });
      db.mocks.limitMock.mockResolvedValueOnce([user]);

      const err = await getRejection(
        service.login({ email: user.email, password: REAL_PASSWORD }, '203.0.113.5', 'jest'),
      );

      expect(forbiddenSecretHits(err)).toEqual([]);
    });

    it('the IP-throttled (429) exception', async () => {
      const { service, throttleService } = await buildService();
      throttleService.isIpThrottled.mockResolvedValueOnce(true);

      const err = await getRejection(
        service.login({ email: 'irrelevant@officesync.internal', password: 'x' }, '203.0.113.5', 'jest'),
      );

      expect(forbiddenSecretHits(err)).toEqual([]);
    });

    it('a successful refresh response', async () => {
      const { service, db, tokenService } = await buildService();
      const user = buildUser({ passwordHash: REAL_PASSWORD_HASH, mfaSecret: MFA_SECRET });
      tokenService.verifyRefreshToken.mockResolvedValueOnce({ sub: user.id });
      db.mocks.limitMock.mockResolvedValueOnce([user]);

      const result = await service.refresh({ refreshToken: 'whatever' } as BackOfficeRefreshDto);

      expect(forbiddenSecretHits(result)).toEqual([]);
    });

    it('a failed refresh exception', async () => {
      const { service, db, tokenService } = await buildService();
      tokenService.verifyRefreshToken.mockResolvedValueOnce({ sub: 'a1111111-1111-1111-1111-111111111111' });
      db.mocks.limitMock.mockResolvedValueOnce([]);

      const err = await getRejection(service.refresh({ refreshToken: 'whatever' } as BackOfficeRefreshDto));

      expect(forbiddenSecretHits(err)).toEqual([]);
    });

    it('getProfile', async () => {
      const { service } = await buildService();
      const staff = toContext(buildUser({ mustChangePassword: true }));

      const profile = service.getProfile(staff);

      expect(forbiddenSecretHits(profile)).toEqual([]);
    });

    it('changePassword failure exceptions (wrong current password, and password reuse)', async () => {
      const wrongPw = await buildService();
      const user1 = buildUser({ passwordHash: REAL_PASSWORD_HASH, mfaSecret: MFA_SECRET });
      wrongPw.db.mocks.limitMock.mockResolvedValueOnce([user1]);
      const wrongPwErr = await getRejection(
        wrongPw.service.changePassword(
          toContext(user1),
          { currentPassword: 'nope', newPassword: 'Brand-New-Passw0rd!' },
          '203.0.113.1',
          'jest',
        ),
      );
      expect(forbiddenSecretHits(wrongPwErr)).toEqual([]);

      const reuse = await buildService();
      const user2 = buildUser({ passwordHash: REAL_PASSWORD_HASH, mfaSecret: MFA_SECRET });
      reuse.db.mocks.limitMock.mockResolvedValueOnce([user2]);
      const reuseErr = await getRejection(
        reuse.service.changePassword(
          toContext(user2),
          { currentPassword: REAL_PASSWORD, newPassword: REAL_PASSWORD },
          '203.0.113.1',
          'jest',
        ),
      );
      expect(forbiddenSecretHits(reuseErr)).toEqual([]);
    });
  });

  describe('the 429 bodies for IP throttle and account lockout are identical, not just same status/message', () => {
    it('serializes to the exact same response body (statusCode, message, error)', async () => {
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

      expect(lockedErr.getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
      expect(lockedErr.getStatus()).toBe(throttledErr.getStatus());
      expect(lockedErr.getResponse()).toEqual(throttledErr.getResponse());
      expect(lockedErr.message).toBe(LOCKED_MESSAGE);
      expect(throttledErr.message).toBe(LOCKED_MESSAGE);
    });
  });

  describe('a Redis outage does not break login', () => {
    it('a correct password still logs in successfully with every Redis command rejecting', async () => {
      const { service, db, redisCalls } = await buildServiceWithRealThrottle();
      const user = buildUser({ passwordHash: REAL_PASSWORD_HASH });
      db.mocks.limitMock.mockResolvedValueOnce([user]);

      const result = await service.login({ email: user.email, password: REAL_PASSWORD }, '198.51.100.9', 'jest');

      expect(result.accessToken).toBe('issued-access-token');
      expect(redisCalls.get).toHaveBeenCalled();
      expect(redisCalls.del).toHaveBeenCalled();
    });

    it('a wrong password still returns 401 (never 500) with every Redis command rejecting, and Postgres still records it', async () => {
      const { service, db, redisCalls } = await buildServiceWithRealThrottle({ maxAttempts: 5 });
      const user = buildUser({ passwordHash: REAL_PASSWORD_HASH, failedLoginAttempts: 0 });
      db.mocks.limitMock.mockResolvedValueOnce([user]);

      const err = await getRejection<HttpException>(
        service.login({ email: user.email, password: 'still-wrong' }, '198.51.100.9', 'jest'),
      );

      expect(err).toBeInstanceOf(UnauthorizedException);
      expect(err.message).toBe(INVALID_CREDENTIALS_MESSAGE);
      // Postgres still recorded the attempt (as an atomic SQL increment, hence an expression
      // rather than a literal) even though every Redis command failed.
      const [incrementArgs] = db.mocks.setMock.mock.calls[0] as [Record<string, unknown>];
      expect(typeof incrementArgs.failedLoginAttempts).toBe('object');
      expect(redisCalls.multi).toHaveBeenCalled();
    });

    it('the per-account Postgres lockout still fires a 429 across repeated wrong passwords, with Redis down throughout', async () => {
      const { service, db } = await buildServiceWithRealThrottle({ maxAttempts: 2, lockMinutes: 10 });

      const first = buildUser({ passwordHash: REAL_PASSWORD_HASH, failedLoginAttempts: 0 });
      db.mocks.limitMock.mockResolvedValueOnce([first]);
      const firstErr = await getRejection<HttpException>(
        service.login({ email: first.email, password: 'still-wrong' }, '198.51.100.9', 'jest'),
      );
      expect(firstErr.getStatus()).toBe(HttpStatus.UNAUTHORIZED);

      const second = buildUser({ passwordHash: REAL_PASSWORD_HASH, failedLoginAttempts: 1 });
      db.mocks.limitMock.mockResolvedValueOnce([second]);
      db.mocks.returningMock.mockResolvedValueOnce([{ failedLoginAttempts: 2 }]);
      const secondErr = await getRejection<HttpException>(
        service.login({ email: second.email, password: 'still-wrong' }, '198.51.100.9', 'jest'),
      );

      expect(secondErr.getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
      expect(secondErr.message).toBe(LOCKED_MESSAGE);
    });
  });
});
