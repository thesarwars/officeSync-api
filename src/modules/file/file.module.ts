import { Module, forwardRef } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { DatabaseModule } from '../../core/db';
import { FileController } from './file.controller';
import { FileService } from './file.service';
import { StorageService } from './storage.service';
import { FileAccessGuard } from './guards/file-access.guard';
import { UserModule } from '../user/user.module';

/**
 * File module for handling file uploads, downloads, and management
 */
@Module({
  imports: [ConfigModule, DatabaseModule, forwardRef(() => UserModule)],
  controllers: [FileController],
  providers: [FileService, StorageService, FileAccessGuard],
  exports: [FileService, StorageService],
})
export class FileModule {}
