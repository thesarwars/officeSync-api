import { createHash } from 'crypto';

import { Injectable, Inject } from '@nestjs/common';
import { Logger } from 'nestjs-pino';
import Redis from 'ioredis';

import { REDIS_CONNECTION } from '../../../core/queue/queue.module';

/** Redis key prefixes for the back-office login counters. */
const IP_KEY_PREFIX = 'bo:login:ip:';
const IDENTITY_KEY_PREFIX = 'bo:login:id:';

/** Window during which failed attempts accumulate, in seconds. */
export const BACKOFFICE_LOGIN_THROTTLE_WINDOW_SECONDS = 900;

/** Failures allowed from a single IP within the window before it is throttled. */
export const BACKOFFICE_LOGIN_THROTTLE_THRESHOLD = 20;

/**
 * Failures allowed against a single submitted email within the window. Deliberately the
 * same order as the per-account lockout so a *nonexistent* email also reaches 429 — see
 * the class doc.
 */
export const BACKOFFICE_LOGIN_IDENTITY_THRESHOLD = 5;

/**
 * How long a single Redis command may take before it is treated as unavailable.
 *
 * This is load-bearing, not belt-and-braces. The injected client is the shared BullMQ
 * connection from `queue.module.ts`, built with `maxRetriesPerRequest: null` and ioredis's
 * default `enableOfflineQueue: true`. With Redis down, ioredis therefore **queues commands
 * and waits indefinitely** rather than rejecting — so a bare `await this.redis.get(...)`
 * never settles and a `catch` around it never runs. Without this timeout, "degrades open"
 * would in reality be "login hangs", i.e. the whole back office locked out: exactly the
 * outcome the degrade-open rule exists to prevent.
 */
const REDIS_COMMAND_TIMEOUT_MS = 200;

/**
 * Brute-force throttle for `POST /back-office/auth/login` (STORY-037).
 *
 * Two counters, both independent of the per-account lockout
 * (`failed_login_attempts`/`locked_until` on `backoffice_users`):
 *
 * - **Per IP** (`bo:login:ip:<ip>`, threshold {@link BACKOFFICE_LOGIN_THROTTLE_THRESHOLD}) —
 *   catches an attacker spraying many different staff emails from one source, which no
 *   single account's counter ever sees in aggregate.
 * - **Per submitted identity** (`bo:login:id:<sha256(email)>`, threshold
 *   {@link BACKOFFICE_LOGIN_IDENTITY_THRESHOLD}) — this one exists to close an enumeration
 *   oracle. The Postgres lockout can only ever fire for a row that exists and is active, so
 *   with an account-only counter, five wrong passwords return 429 for a real active address
 *   and 401 for an unknown or deactivated one: five requests, no statistics, and the
 *   attacker knows which emails are live staff. Counting against the *submitted* email
 *   instead of the resolved row makes 429 reachable for any address. The email is hashed so
 *   Redis never holds staff addresses in plaintext.
 *
 * **Degrades open.** If Redis is unreachable or slow, every method logs at `warn` and
 * behaves as "not throttled". An infrastructure outage must not lock the entire team out of
 * the back office; the Postgres per-account lockout is the compensating control and keeps
 * working. The documented consequence is that the enumeration oracle above reopens while
 * Redis is down.
 */
@Injectable()
export class BackOfficeLoginThrottleService {
  constructor(
    @Inject(REDIS_CONNECTION) private readonly redis: Redis,
    private readonly logger: Logger,
  ) {}

  /** Whether `ip` has reached the IP failure threshold within the current window. */
  async isIpThrottled(ip: string): Promise<boolean> {
    return this.isOverThreshold(this.ipKey(ip), BACKOFFICE_LOGIN_THROTTLE_THRESHOLD, 'isIpThrottled');
  }

  /** Whether the submitted `email` has reached the identity failure threshold. */
  async isIdentityThrottled(email: string): Promise<boolean> {
    return this.isOverThreshold(this.identityKey(email), BACKOFFICE_LOGIN_IDENTITY_THRESHOLD, 'isIdentityThrottled');
  }

  /**
   * Records one failed attempt against both counters. Called on **every** 401/429 exit of
   * `login`, including unknown-email and inactive-account paths — an attacker must not be
   * able to probe for free simply by guessing addresses that do not exist.
   */
  async recordFailure(ip: string, email: string): Promise<void> {
    await Promise.all([this.increment(this.ipKey(ip)), this.increment(this.identityKey(email))]);
  }

  /** Clears both counters after a successful login. */
  async clear(ip: string, email: string): Promise<void> {
    try {
      await this.withTimeout(this.redis.del(this.ipKey(ip), this.identityKey(email)), 'clear');
    } catch (error: unknown) {
      this.warnDegraded('clear', error);
    }
  }

  private async isOverThreshold(key: string, threshold: number, method: string): Promise<boolean> {
    try {
      const raw = await this.withTimeout(this.redis.get(key), method);
      const count = raw === null ? 0 : Number(raw);
      return Number.isFinite(count) && count >= threshold;
    } catch (error: unknown) {
      this.warnDegraded(method, error);
      return false;
    }
  }

  /**
   * INCR and the TTL are issued as one MULTI. Two separate commands would leave a window
   * where the INCR lands and the EXPIRE does not (transient error, failover, process death
   * between them), stranding the key at `TTL = -1` — after which the counter only ever
   * climbs and that IP is throttled permanently, with no recovery short of a manual `DEL`.
   * `EXPIRE … NX` sets the TTL only when the key has none, so a persistent attacker cannot
   * keep pushing their own window's expiry forward on every failure.
   */
  private async increment(key: string): Promise<void> {
    try {
      await this.withTimeout(
        this.redis.multi().incr(key).expire(key, BACKOFFICE_LOGIN_THROTTLE_WINDOW_SECONDS, 'NX').exec(),
        'recordFailure',
      );
    } catch (error: unknown) {
      this.warnDegraded('recordFailure', error);
    }
  }

  private async withTimeout<T>(command: Promise<T>, method: string): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        command,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(
            () => reject(new Error(`Redis command timed out after ${REDIS_COMMAND_TIMEOUT_MS}ms in ${method}`)),
            REDIS_COMMAND_TIMEOUT_MS,
          );
        }),
      ]);
    } finally {
      if (timer) {
        clearTimeout(timer);
      }
    }
  }

  private ipKey(ip: string): string {
    return `${IP_KEY_PREFIX}${ip}`;
  }

  /** SHA-256 so Redis never stores staff email addresses in plaintext. */
  private identityKey(email: string): string {
    const hashed = createHash('sha256').update(email.trim().toLowerCase()).digest('hex');
    return `${IDENTITY_KEY_PREFIX}${hashed}`;
  }

  private warnDegraded(method: string, error: unknown): void {
    const err = error instanceof Error ? error : new Error(String(error));
    this.logger.warn(
      { err, method },
      'BackOfficeLoginThrottleService: Redis unavailable, degrading open (not throttled)',
    );
  }
}
