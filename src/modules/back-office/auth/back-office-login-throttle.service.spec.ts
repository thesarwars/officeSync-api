import { createHash } from 'crypto';

import { Test } from '@nestjs/testing';
import { Logger } from 'nestjs-pino';
import type Redis from 'ioredis';

import { REDIS_CONNECTION } from '../../../core/queue/queue.module';
import {
  BackOfficeLoginThrottleService,
  BACKOFFICE_LOGIN_IDENTITY_THRESHOLD,
  BACKOFFICE_LOGIN_THROTTLE_THRESHOLD,
  BACKOFFICE_LOGIN_THROTTLE_WINDOW_SECONDS,
} from './back-office-login-throttle.service';

describe('BackOfficeLoginThrottleService', () => {
  let service: BackOfficeLoginThrottleService;
  let getMock: jest.Mock;
  let delMock: jest.Mock;
  let multiMock: jest.Mock;
  let incrMock: jest.Mock;
  let expireMock: jest.Mock;
  let execMock: jest.Mock;
  let warnMock: jest.Mock;

  const IP = '203.0.113.7';
  const EMAIL = 'ops@officesync.dev';
  const IP_KEY = `bo:login:ip:${IP}`;
  const IDENTITY_KEY = `bo:login:id:${createHash('sha256').update(EMAIL).digest('hex')}`;

  beforeEach(async () => {
    getMock = jest.fn().mockResolvedValue(null);
    delMock = jest.fn().mockResolvedValue(1);
    execMock = jest.fn().mockResolvedValue([]);
    incrMock = jest.fn();
    expireMock = jest.fn();
    // Chainable MULTI stub: .multi().incr(k).expire(k, ttl, 'NX').exec()
    multiMock = jest.fn(() => {
      const chain = { incr: incrMock, expire: expireMock, exec: execMock };
      incrMock.mockReturnValue(chain);
      expireMock.mockReturnValue(chain);
      return chain;
    });
    warnMock = jest.fn();

    const redis = { get: getMock, del: delMock, multi: multiMock } as unknown as Redis;
    const logger = { warn: warnMock, log: jest.fn(), error: jest.fn(), debug: jest.fn() };

    const moduleRef = await Test.createTestingModule({
      providers: [
        BackOfficeLoginThrottleService,
        { provide: REDIS_CONNECTION, useValue: redis },
        { provide: Logger, useValue: logger },
      ],
    }).compile();

    service = moduleRef.get(BackOfficeLoginThrottleService);
  });

  describe('constants', () => {
    it('exposes the documented thresholds and window', () => {
      expect(BACKOFFICE_LOGIN_THROTTLE_THRESHOLD).toBe(20);
      expect(BACKOFFICE_LOGIN_IDENTITY_THRESHOLD).toBe(5);
      expect(BACKOFFICE_LOGIN_THROTTLE_WINDOW_SECONDS).toBe(900);
    });
  });

  describe('isIpThrottled', () => {
    it('is false below the threshold and true at or above it', async () => {
      getMock.mockResolvedValueOnce(String(BACKOFFICE_LOGIN_THROTTLE_THRESHOLD - 1));
      await expect(service.isIpThrottled(IP)).resolves.toBe(false);

      getMock.mockResolvedValueOnce(String(BACKOFFICE_LOGIN_THROTTLE_THRESHOLD));
      await expect(service.isIpThrottled(IP)).resolves.toBe(true);

      getMock.mockResolvedValueOnce(String(BACKOFFICE_LOGIN_THROTTLE_THRESHOLD + 50));
      await expect(service.isIpThrottled(IP)).resolves.toBe(true);
    });

    it('reads the ip-prefixed key and treats a missing key as zero', async () => {
      getMock.mockResolvedValueOnce(null);

      await expect(service.isIpThrottled(IP)).resolves.toBe(false);
      expect(getMock).toHaveBeenCalledWith(IP_KEY);
    });

    it('treats a non-numeric value as not throttled rather than NaN-comparing', async () => {
      getMock.mockResolvedValueOnce('garbage');

      await expect(service.isIpThrottled(IP)).resolves.toBe(false);
    });
  });

  describe('isIdentityThrottled', () => {
    it('trips at the lower identity threshold, so an unknown email can also reach 429', async () => {
      getMock.mockResolvedValueOnce(String(BACKOFFICE_LOGIN_IDENTITY_THRESHOLD - 1));
      await expect(service.isIdentityThrottled(EMAIL)).resolves.toBe(false);

      getMock.mockResolvedValueOnce(String(BACKOFFICE_LOGIN_IDENTITY_THRESHOLD));
      await expect(service.isIdentityThrottled(EMAIL)).resolves.toBe(true);
    });

    it('hashes the email so Redis never holds a plaintext staff address', async () => {
      await service.isIdentityThrottled(EMAIL);

      expect(getMock).toHaveBeenCalledWith(IDENTITY_KEY);
      const [[key]] = getMock.mock.calls as string[][];
      expect(key).not.toContain(EMAIL);
      expect(key).not.toContain('officesync.dev');
    });

    it('normalizes case and surrounding whitespace to the same key', async () => {
      await service.isIdentityThrottled(`  ${EMAIL.toUpperCase()}  `);

      expect(getMock).toHaveBeenCalledWith(IDENTITY_KEY);
    });
  });

  describe('recordFailure', () => {
    it('increments BOTH counters, each in one MULTI, with EXPIRE ... NX', async () => {
      await service.recordFailure(IP, EMAIL);

      expect(multiMock).toHaveBeenCalledTimes(2);
      expect(incrMock).toHaveBeenCalledWith(IP_KEY);
      expect(incrMock).toHaveBeenCalledWith(IDENTITY_KEY);
      // NX, so a persistent attacker cannot keep pushing their own window's expiry forward.
      expect(expireMock).toHaveBeenCalledWith(IP_KEY, BACKOFFICE_LOGIN_THROTTLE_WINDOW_SECONDS, 'NX');
      expect(expireMock).toHaveBeenCalledWith(IDENTITY_KEY, BACKOFFICE_LOGIN_THROTTLE_WINDOW_SECONDS, 'NX');
      expect(execMock).toHaveBeenCalledTimes(2);
    });

    it('never issues INCR and EXPIRE as separate top-level commands', async () => {
      // Two separate commands leave a window where the INCR lands and the EXPIRE does not,
      // stranding the key at TTL = -1; the counter then only climbs and that IP is throttled
      // permanently, with no recovery short of a manual DEL.
      await service.recordFailure(IP, EMAIL);

      const redis = (service as unknown as { redis: Record<string, unknown> }).redis;
      expect(redis.incr).toBeUndefined();
      expect(redis.expire).toBeUndefined();
    });
  });

  describe('clear', () => {
    it('deletes both keys in one call', async () => {
      await service.clear(IP, EMAIL);

      expect(delMock).toHaveBeenCalledWith(IP_KEY, IDENTITY_KEY);
    });
  });

  describe('degrades open when Redis is unavailable', () => {
    it('isIpThrottled returns false and warns when the command rejects', async () => {
      getMock.mockRejectedValueOnce(new Error('ECONNREFUSED'));

      await expect(service.isIpThrottled(IP)).resolves.toBe(false);
      expect(warnMock).toHaveBeenCalledTimes(1);
    });

    it('isIdentityThrottled returns false and warns when the command rejects', async () => {
      getMock.mockRejectedValueOnce(new Error('ECONNREFUSED'));

      await expect(service.isIdentityThrottled(EMAIL)).resolves.toBe(false);
      expect(warnMock).toHaveBeenCalledTimes(1);
    });

    it('recordFailure swallows and warns when the MULTI rejects', async () => {
      execMock.mockRejectedValue(new Error('ECONNREFUSED'));

      await expect(service.recordFailure(IP, EMAIL)).resolves.toBeUndefined();
      expect(warnMock).toHaveBeenCalledTimes(2); // one per counter
    });

    it('clear swallows and warns when the command rejects', async () => {
      delMock.mockRejectedValueOnce(new Error('ECONNREFUSED'));

      await expect(service.clear(IP, EMAIL)).resolves.toBeUndefined();
      expect(warnMock).toHaveBeenCalledTimes(1);
    });

    /**
     * Why the timeout exists at all. The injected client is the shared BullMQ connection,
     * built with `maxRetriesPerRequest: null` and ioredis's default `enableOfflineQueue`, so
     * with Redis actually down it QUEUES commands and waits indefinitely instead of
     * rejecting. A bare await would hang forever and the degrade-open catch would never run,
     * so "degrades open" would in reality be "login hangs" — the entire back office locked
     * out. A rejecting mock cannot catch this; only a never-settling one can.
     */
    it('does not hang when a command never settles: times out and degrades open', async () => {
      getMock.mockReturnValueOnce(new Promise(() => {}));

      await expect(service.isIpThrottled(IP)).resolves.toBe(false);
      expect(warnMock).toHaveBeenCalledTimes(1);
      const [payload] = warnMock.mock.calls[0] as [{ err: Error }];
      expect(payload.err.message).toMatch(/timed out/i);
    }, 10_000);

    it('recordFailure also times out rather than hanging', async () => {
      execMock.mockReturnValue(new Promise(() => {}));

      await expect(service.recordFailure(IP, EMAIL)).resolves.toBeUndefined();
      expect(warnMock).toHaveBeenCalledTimes(2);
    }, 10_000);
  });
});
