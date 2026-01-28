import { Injectable, Logger, Inject } from '@nestjs/common';
import Redis from 'ioredis';
import { REDIS_CONNECTION } from '../../../core/queue/queue.module';
import { PresenceStatus } from '../dto/websocket-event.dto';
import { Cron, CronExpression } from '@nestjs/schedule';
import { DRIZZLE_CLIENT, type Database } from '../../../core/db';
import { users } from '../../user/schema/user.schema';
import { eq } from 'drizzle-orm';

/**
 * Presence data structure stored in Redis
 */
interface PresenceData {
  status: PresenceStatus;
  lastSeen: string;
  socketId: string;
  tenantId: string;
}

/**
 * Presence Service
 * Manages user online/offline status and last seen timestamps
 * Uses Redis for fast lookups and periodic database sync for persistence
 */
@Injectable()
export class PresenceService {
  private readonly logger = new Logger(PresenceService.name);
  private readonly PRESENCE_KEY_PREFIX = 'presence:';
  private readonly PRESENCE_TTL = 300; // 5 minutes
  private readonly pendingUpdates = new Map<string, Date>();

  constructor(
    @Inject(REDIS_CONNECTION) private readonly redis: Redis,
    @Inject(DRIZZLE_CLIENT) private readonly db: Database,
  ) {}

  /**
   * Mark user as online
   */
  async setOnline(userId: string, tenantId: string, socketId: string): Promise<void> {
    const key = `${this.PRESENCE_KEY_PREFIX}${userId}`;
    const presenceData: PresenceData = {
      status: PresenceStatus.ONLINE,
      lastSeen: new Date().toISOString(),
      socketId,
      tenantId,
    };

    await this.redis.setex(key, this.PRESENCE_TTL, JSON.stringify(presenceData));
    
    // Mark for database update
    this.pendingUpdates.set(userId, new Date());
    
    this.logger.log(`User ${userId} marked as online`);
  }

  /**
   * Mark user as offline
   */
  async setOffline(userId: string): Promise<void> {
    const key = `${this.PRESENCE_KEY_PREFIX}${userId}`;
    const existingData = await this.redis.get(key);

    if (existingData) {
      const presenceData: PresenceData = JSON.parse(existingData);
      presenceData.status = PresenceStatus.OFFLINE;
      presenceData.lastSeen = new Date().toISOString();

      // Set with shorter TTL for offline status
      await this.redis.setex(key, 60, JSON.stringify(presenceData));
      
      // Immediately update database for offline status
      await this.updateLastSeenInDb(userId, new Date());
      this.pendingUpdates.delete(userId);
      
      this.logger.log(`User ${userId} marked as offline`);
    }
  }

  /**
   * Update user status (online, away, busy)
   */
  async updateStatus(userId: string, status: PresenceStatus): Promise<void> {
    const key = `${this.PRESENCE_KEY_PREFIX}${userId}`;
    const existingData = await this.redis.get(key);

    if (existingData) {
      const presenceData: PresenceData = JSON.parse(existingData);
      presenceData.status = status;
      presenceData.lastSeen = new Date().toISOString();

      await this.redis.setex(key, this.PRESENCE_TTL, JSON.stringify(presenceData));
      this.logger.log(`User ${userId} status updated to ${status}`);
    }
  }

  /**
   * Get user presence status
   */
  async getUserStatus(userId: string): Promise<PresenceData | null> {
    const key = `${this.PRESENCE_KEY_PREFIX}${userId}`;
    const data = await this.redis.get(key);

    if (!data) {
      return null;
    }

    return JSON.parse(data);
  }

  /**
   * Check if user is online
   */
  async isUserOnline(userId: string): Promise<boolean> {
    const status = await this.getUserStatus(userId);
    return status?.status === PresenceStatus.ONLINE;
  }

  /**
   * Get all online users for a tenant
   */
  async getOnlineUsers(tenantId: string): Promise<string[]> {
    const keys = await this.redis.keys(`${this.PRESENCE_KEY_PREFIX}*`);
    const onlineUsers: string[] = [];

    for (const key of keys) {
      const data = await this.redis.get(key);
      if (data) {
        const presenceData: PresenceData = JSON.parse(data);
        if (presenceData.tenantId === tenantId && presenceData.status === PresenceStatus.ONLINE) {
          const userId = key.replace(this.PRESENCE_KEY_PREFIX, '');
          onlineUsers.push(userId);
        }
      }
    }

    return onlineUsers;
  }

  /**
   * Get online users count for a tenant
   */
  async getOnlineUsersCount(tenantId: string): Promise<number> {
    const onlineUsers = await this.getOnlineUsers(tenantId);
    return onlineUsers.length;
  }

  /**
   * Refresh presence TTL (heartbeat)
   */
  async refreshPresence(userId: string): Promise<void> {
    const key = `${this.PRESENCE_KEY_PREFIX}${userId}`;
    const data = await this.redis.get(key);

    if (data) {
      const presenceData: PresenceData = JSON.parse(data);
      presenceData.lastSeen = new Date().toISOString();
      await this.redis.setex(key, this.PRESENCE_TTL, JSON.stringify(presenceData));
      
      // Mark for database update
      this.pendingUpdates.set(userId, new Date());
    }
  }

  /**
   * Batch update last_seen_at in database
   * Runs every 5 minutes via cron
   */
  @Cron(CronExpression.EVERY_5_MINUTES)
  async syncLastSeenToDatabase(): Promise<void> {
    if (this.pendingUpdates.size === 0) {
      return;
    }

    this.logger.log(`Syncing last_seen for ${this.pendingUpdates.size} users to database`);

    const updates = Array.from(this.pendingUpdates.entries());
    this.pendingUpdates.clear();

    for (const [userId, lastSeen] of updates) {
      try {
        await this.updateLastSeenInDb(userId, lastSeen);
      } catch (error) {
        this.logger.error(`Failed to update last_seen for user ${userId}: ${error.message}`);
      }
    }

    this.logger.log('Completed last_seen database sync');
  }

  /**
   * Update last_seen_at in database for a single user
   */
  private async updateLastSeenInDb(userId: string, lastSeen: Date): Promise<void> {
    await this.db
      .update(users)
      .set({ lastSeenAt: lastSeen })
      .where(eq(users.id, userId));
  }

  /**
   * Clean up expired presence data
   * Redis handles TTL automatically, but this can be used for manual cleanup
   */
  async cleanupExpiredPresence(): Promise<void> {
    const keys = await this.redis.keys(`${this.PRESENCE_KEY_PREFIX}*`);
    let cleanedCount = 0;

    for (const key of keys) {
      const ttl = await this.redis.ttl(key);
      if (ttl < 0) {
        await this.redis.del(key);
        cleanedCount++;
      }
    }

    if (cleanedCount > 0) {
      this.logger.log(`Cleaned up ${cleanedCount} expired presence records`);
    }
  }
}
