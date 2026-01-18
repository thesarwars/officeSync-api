import { Module, Global } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { Queue } from 'bullmq';
import Redis from 'ioredis';
import { QUEUE_NAMES, QUEUE_CONFIG } from './queues';

/**
 * Provider token for activity logger queue
 */
export const ACTIVITY_LOGGER_QUEUE = 'ACTIVITY_LOGGER_QUEUE';

/**
 * Provider token for Redis connection
 */
export const REDIS_CONNECTION = 'REDIS_CONNECTION';

/**
 * Queue Module
 * Provides BullMQ queue infrastructure with Redis connection
 * This module is global and can be imported anywhere
 */
@Global()
@Module({
  imports: [ConfigModule],
  providers: [
    {
      provide: REDIS_CONNECTION,
      useFactory: (configService: ConfigService) => {
        const redis = new Redis({
          host: configService.get<string>('REDIS_HOST', 'localhost'),
          port: configService.get<number>('REDIS_PORT', 6379),
          password: configService.get<string>('REDIS_PASSWORD'),
          maxRetriesPerRequest: null,
          retryStrategy: (times: number) => {
            const delay = Math.min(times * 50, 2000);
            return delay;
          },
        });

        redis.on('connect', () => {
          console.log('✓ Redis connected for BullMQ');
        });

        redis.on('error', (err) => {
          console.error('Redis connection error:', err);
        });

        return redis;
      },
      inject: [ConfigService],
    },
    {
      provide: ACTIVITY_LOGGER_QUEUE,
      useFactory: (redis: Redis) => {
        return new Queue(QUEUE_NAMES.ACTIVITY_LOGGER, {
          connection: redis,
          defaultJobOptions: QUEUE_CONFIG.defaultJobOptions,
        });
      },
      inject: [REDIS_CONNECTION],
    },
  ],
  exports: [ACTIVITY_LOGGER_QUEUE, REDIS_CONNECTION],
})
export class QueueModule {}
