import { UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';

import { AuthService } from '../auth.service';
import { JwtStrategy } from './jwt.strategy';

const customerUser = {
  id: 'e3f1c9a2-4b6d-4e2a-9a3c-1f2b3c4d5e6f',
  tenantId: 'a1b2c3d4-5e6f-4a7b-8c9d-0e1f2a3b4c5d',
  email: 'customer@officesync.dev',
  displayName: 'Customer One',
  role: 'admin',
  msUserId: null,
  lastActiveWorkspaceId: null,
};

async function buildStrategy(validateUser: jest.Mock) {
  const configService = { get: jest.fn().mockReturnValue('test-jwt-secret-min-32-characters-long') };
  const authService = { validateUser };

  const moduleRef = await Test.createTestingModule({
    providers: [
      JwtStrategy,
      { provide: ConfigService, useValue: configService },
      { provide: AuthService, useValue: authService },
    ],
  }).compile();

  return moduleRef.get(JwtStrategy);
}

describe('JwtStrategy', () => {
  it('accepts a normal customer payload and returns the user payload', async () => {
    const validateUser = jest.fn().mockResolvedValue(customerUser);
    const strategy = await buildStrategy(validateUser);

    const payload = {
      id: customerUser.id,
      tenantId: customerUser.tenantId,
      email: customerUser.email,
      displayName: customerUser.displayName,
      role: customerUser.role,
      msUserId: customerUser.msUserId,
    };

    await expect(strategy.validate(payload)).resolves.toEqual(payload);
    expect(validateUser).toHaveBeenCalledWith(customerUser.id);
  });

  it('rejects with 401 a payload carrying typ "backoffice", even when the user exists', async () => {
    // ADR-001 defence in depth: differing signing secrets already make a real back-office
    // token unverifiable here, but this proves the second layer independently of the first —
    // authService.validateUser would happily resolve the same id if it were ever reached.
    const validateUser = jest.fn().mockResolvedValue(customerUser);
    const strategy = await buildStrategy(validateUser);

    const payload = {
      id: customerUser.id,
      tenantId: customerUser.tenantId,
      email: customerUser.email,
      displayName: customerUser.displayName,
      role: customerUser.role,
      msUserId: customerUser.msUserId,
      typ: 'backoffice',
    };

    await expect(strategy.validate(payload)).rejects.toThrow(UnauthorizedException);
    expect(validateUser).not.toHaveBeenCalled();
  });

  it('rejects with 401 when the user is not found or inactive', async () => {
    const validateUser = jest.fn().mockResolvedValue(undefined);
    const strategy = await buildStrategy(validateUser);

    const payload = {
      id: customerUser.id,
      tenantId: customerUser.tenantId,
      email: customerUser.email,
      displayName: customerUser.displayName,
      role: customerUser.role,
      msUserId: customerUser.msUserId,
    };

    await expect(strategy.validate(payload)).rejects.toThrow(UnauthorizedException);
  });
});
