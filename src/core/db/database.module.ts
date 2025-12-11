import { Module } from '@nestjs/common';
import { DrizzleProvider } from './index';

/**
 * Database Module
 * Provides Drizzle database client to other modules
 */
@Module({
  providers: [DrizzleProvider],
  exports: [DrizzleProvider],
})
export class DatabaseModule {}
