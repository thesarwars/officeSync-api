import { Module, forwardRef } from '@nestjs/common';
import { UserController } from './user.controller';
import { MyController } from './my.controller';
import { UserService } from './user.service';
import { DatabaseModule } from '../../core/db';
import { ProjectModule } from '../project/project.module';
import { TaskModule } from '../task/task.module';

/**
 * User Module
 * Handles user/member management and user-specific data
 */
@Module({
  imports: [DatabaseModule, forwardRef(() => ProjectModule), forwardRef(() => TaskModule)],
  controllers: [UserController, MyController],
  providers: [UserService],
  exports: [UserService],
})
export class UserModule {}
