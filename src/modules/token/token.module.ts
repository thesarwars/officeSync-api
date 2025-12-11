import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../core/db';
import { TokenService } from './token.service';

/**
 * Token Module
 * Provides token persistence for authentication and integration
 */
@Module({
  imports: [DatabaseModule],
  providers: [TokenService],
  exports: [TokenService],
})
export class TokenModule {}
