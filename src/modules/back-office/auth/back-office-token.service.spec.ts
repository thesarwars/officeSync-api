import { ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';

import type { BackofficeRole } from '../schema/backoffice-user.schema';
import {
  BackOfficeTokenService,
  type BackofficeAccessTokenPayload,
  type BackofficeRefreshTokenPayload,
} from './back-office-token.service';

const ACCESS_SECRET = 'test-backoffice-access-secret-min-32-characters-long';
const REFRESH_SECRET = 'test-backoffice-refresh-secret-min-32-characters-long';
// Stand-in for the customer app's JWT_SECRET, deliberately a different value, to prove
// isolation (test 2) rather than just asserting "some" secret was used.
const CUSTOMER_SECRET = 'test-customer-jwt-secret-min-32-characters-long';

const staff = {
  id: '3f2b8c4e-1d5a-4b7e-9c26-8a1f0d3e5b74',
  email: 'staff@officesync.internal',
  role: 'support' as BackofficeRole,
};

type Env = Partial<{
  BACKOFFICE_JWT_SECRET: string;
  BACKOFFICE_JWT_EXPIRES_IN: string;
  BACKOFFICE_REFRESH_SECRET: string;
  BACKOFFICE_REFRESH_EXPIRES_IN: string;
}>;

/**
 * A real `ConfigService`-shaped fake (not a mock of `BackOfficeTokenService`'s own logic):
 * returns the given values, or the caller-supplied default, exactly like `ConfigService.get`.
 */
function fakeConfigService(env: Env) {
  return {
    get: jest.fn((key: string, defaultValue?: string) => {
      const value = (env as Record<string, string | undefined>)[key];
      return value ?? defaultValue;
    }),
  };
}

/** Builds the service with a real `JwtService` (no mocking of sign/verify) so isolation is proven by real crypto. */
async function buildService(env: Env) {
  const configService = fakeConfigService(env);

  const moduleRef = await Test.createTestingModule({
    providers: [BackOfficeTokenService, JwtService, { provide: ConfigService, useValue: configService }],
  }).compile();

  return { service: moduleRef.get(BackOfficeTokenService), jwtService: moduleRef.get(JwtService), configService };
}

function fullEnv(overrides: Env = {}): Env {
  return {
    BACKOFFICE_JWT_SECRET: ACCESS_SECRET,
    BACKOFFICE_JWT_EXPIRES_IN: '8h',
    BACKOFFICE_REFRESH_SECRET: REFRESH_SECRET,
    BACKOFFICE_REFRESH_EXPIRES_IN: '1d',
    ...overrides,
  };
}

describe('BackOfficeTokenService', () => {
  describe('issueTokens', () => {
    it('issues an access token that verifies against BACKOFFICE_JWT_SECRET and carries sub/email/role/typ', async () => {
      const { service, jwtService } = await buildService(fullEnv());

      const tokens = await service.issueTokens(staff);

      const payload = await jwtService.verifyAsync<BackofficeAccessTokenPayload>(tokens.accessToken, {
        secret: ACCESS_SECRET,
        algorithms: ['HS256'],
      });
      expect(payload).toMatchObject({
        sub: staff.id,
        email: staff.email,
        role: staff.role,
        typ: 'backoffice',
      });
    });

    it('does NOT verify the access token against a different (customer-shaped) secret — real crypto, no mocks', async () => {
      const { service, jwtService } = await buildService(fullEnv());

      const tokens = await service.issueTokens(staff);

      await expect(
        jwtService.verifyAsync(tokens.accessToken, { secret: CUSTOMER_SECRET, algorithms: ['HS256'] }),
      ).rejects.toThrow();
      // Sanity: the very same real JwtService instance does accept it against the right secret,
      // proving the rejection above is about the secret and not a broken test token.
      await expect(
        jwtService.verifyAsync(tokens.accessToken, { secret: ACCESS_SECRET, algorithms: ['HS256'] }),
      ).resolves.toMatchObject({ sub: staff.id });
    });

    it('issues a refresh token that does not verify against the access secret, and vice versa', async () => {
      const { service, jwtService } = await buildService(fullEnv());

      const tokens = await service.issueTokens(staff);

      await expect(
        jwtService.verifyAsync(tokens.refreshToken, { secret: ACCESS_SECRET, algorithms: ['HS256'] }),
      ).rejects.toThrow();
      await expect(
        jwtService.verifyAsync(tokens.accessToken, { secret: REFRESH_SECRET, algorithms: ['HS256'] }),
      ).rejects.toThrow();

      const refreshPayload = await jwtService.verifyAsync<BackofficeRefreshTokenPayload>(tokens.refreshToken, {
        secret: REFRESH_SECRET,
        algorithms: ['HS256'],
      });
      expect(refreshPayload).toMatchObject({ sub: staff.id, typ: 'backoffice', use: 'refresh' });
    });

    it('computes expiresIn in seconds from BACKOFFICE_JWT_EXPIRES_IN', async () => {
      const { service } = await buildService(fullEnv({ BACKOFFICE_JWT_EXPIRES_IN: '2h' }));

      const tokens = await service.issueTokens(staff);

      expect(tokens.expiresIn).toBe(2 * 60 * 60);
    });

    it('defaults expiresIn to 8h worth of seconds when BACKOFFICE_JWT_EXPIRES_IN is absent', async () => {
      const { service } = await buildService(fullEnv({ BACKOFFICE_JWT_EXPIRES_IN: undefined }));

      const tokens = await service.issueTokens(staff);

      expect(tokens.expiresIn).toBe(8 * 60 * 60);
    });

    it('throws ServiceUnavailableException when either secret is unconfigured', async () => {
      const { service: noAccess } = await buildService(fullEnv({ BACKOFFICE_JWT_SECRET: undefined }));
      await expect(noAccess.issueTokens(staff)).rejects.toThrow(ServiceUnavailableException);

      const { service: noRefresh } = await buildService(fullEnv({ BACKOFFICE_REFRESH_SECRET: undefined }));
      await expect(noRefresh.issueTokens(staff)).rejects.toThrow(ServiceUnavailableException);
    });
  });

  describe('verifyRefreshToken', () => {
    it('resolves { sub } for a valid refresh token', async () => {
      const { service } = await buildService(fullEnv());
      const { refreshToken } = await service.issueTokens(staff);

      await expect(service.verifyRefreshToken(refreshToken)).resolves.toEqual({ sub: staff.id });
    });

    it('rejects an access token presented as a refresh token', async () => {
      const { service } = await buildService(fullEnv());
      const { accessToken } = await service.issueTokens(staff);

      await expect(service.verifyRefreshToken(accessToken)).rejects.toThrow(UnauthorizedException);
    });

    it('rejects a token shaped like an access token even when signed with the refresh secret (marker, not just secret)', async () => {
      const { service, jwtService } = await buildService(fullEnv());
      // Simulates the degenerate case the `use: 'refresh'` marker exists for: correct secret,
      // but no refresh marker — same defence BackofficeAuthGuard applies to `typ`.
      const accessShaped = await jwtService.signAsync(
        { sub: staff.id, email: staff.email, role: staff.role, typ: 'backoffice' },
        { secret: REFRESH_SECRET, expiresIn: '1d', algorithm: 'HS256' },
      );

      await expect(service.verifyRefreshToken(accessShaped)).rejects.toThrow(UnauthorizedException);
    });

    it('rejects a token signed with the wrong secret', async () => {
      const { service, jwtService } = await buildService(fullEnv());
      const wrongSecretToken = await jwtService.signAsync(
        { sub: staff.id, typ: 'backoffice', use: 'refresh' },
        { secret: ACCESS_SECRET, expiresIn: '1d', algorithm: 'HS256' },
      );

      await expect(service.verifyRefreshToken(wrongSecretToken)).rejects.toThrow(UnauthorizedException);
    });

    it('rejects a token missing the typ claim', async () => {
      const { service, jwtService } = await buildService(fullEnv());
      const noTyp = await jwtService.signAsync(
        { sub: staff.id, use: 'refresh' },
        { secret: REFRESH_SECRET, expiresIn: '1d', algorithm: 'HS256' },
      );

      await expect(service.verifyRefreshToken(noTyp)).rejects.toThrow(UnauthorizedException);
    });

    it('rejects a token with the wrong typ claim', async () => {
      const { service, jwtService } = await buildService(fullEnv());
      const wrongTyp = await jwtService.signAsync(
        { sub: staff.id, typ: 'customer', use: 'refresh' },
        { secret: REFRESH_SECRET, expiresIn: '1d', algorithm: 'HS256' },
      );

      await expect(service.verifyRefreshToken(wrongTyp)).rejects.toThrow(UnauthorizedException);
    });

    it('rejects a token whose sub is not a uuid', async () => {
      const { service, jwtService } = await buildService(fullEnv());
      const nonUuidSub = await jwtService.signAsync(
        { sub: 'not-a-uuid', typ: 'backoffice', use: 'refresh' },
        { secret: REFRESH_SECRET, expiresIn: '1d', algorithm: 'HS256' },
      );

      await expect(service.verifyRefreshToken(nonUuidSub)).rejects.toThrow(UnauthorizedException);
    });

    it('rejects an expired token', async () => {
      const { service, jwtService } = await buildService(fullEnv());
      const expired = await jwtService.signAsync(
        { sub: staff.id, typ: 'backoffice', use: 'refresh' },
        { secret: REFRESH_SECRET, expiresIn: -10, algorithm: 'HS256' },
      );

      await expect(service.verifyRefreshToken(expired)).rejects.toThrow(UnauthorizedException);
    });

    it('throws ServiceUnavailableException when the refresh secret is unconfigured', async () => {
      const { service } = await buildService(fullEnv({ BACKOFFICE_REFRESH_SECRET: undefined }));

      await expect(service.verifyRefreshToken('anything')).rejects.toThrow(ServiceUnavailableException);
    });
  });

  describe('construction with no secrets configured', () => {
    it('constructs without throwing, and only fails per-call (unconfigured means unavailable, never open)', async () => {
      await expect(buildService({})).resolves.toBeDefined();

      const { service } = await buildService({});
      await expect(service.issueTokens(staff)).rejects.toThrow(ServiceUnavailableException);
      await expect(service.verifyRefreshToken('anything')).rejects.toThrow(ServiceUnavailableException);
    });
  });
});
