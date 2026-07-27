import { Provider } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createDrizzleClient, Database } from '../../config/database.config';
import { Logger } from 'nestjs-pino';

/**
 * Injection token for Drizzle database client
 */
export const DRIZZLE_CLIENT = Symbol('DRIZZLE_CLIENT');

/**
 * NestJS provider for Drizzle database client
 * Uses factory pattern for dependency injection
 */
export const DrizzleProvider: Provider = {
  provide: DRIZZLE_CLIENT,
  useFactory: (config: ConfigService, logger: Logger): Database => {
    return createDrizzleClient(config, logger);
  },
  inject: [ConfigService, Logger],
};

/**
 * Export Database type for use in other modules
 */
export type { Database };

/**
 * Transaction types for the `tx ?? this.db` convention — see
 * config/database.config.ts.
 */
export type { DbExecutor, DbTransaction } from '../../config/database.config';

/**
 * Export DatabaseModule
 */
export { DatabaseModule } from './database.module';
