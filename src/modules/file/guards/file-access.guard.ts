import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  NotFoundException,
  Logger,
} from '@nestjs/common';
import { FileService } from '../file.service';
import { JwtPayload } from '../../../common/interfaces/jwt-payload.interface';

/**
 * FileAccessGuard
 *
 * Ensures users can only access files that:
 * 1. Belong to their tenant
 * 2. Are linked to resources they have access to (project/task/chat)
 *
 * This guard should be applied to endpoints that retrieve or download individual files
 */
@Injectable()
export class FileAccessGuard implements CanActivate {
  private readonly logger = new Logger(FileAccessGuard.name);

  constructor(private readonly fileService: FileService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<{
      user?: JwtPayload;
      tenantId?: string;
      params: { id: string };
    }>();

    const user = request.user;
    const tenantId = request.tenantId;
    const fileId = request.params?.id;

    if (!user || !tenantId) {
      this.logger.warn('FileAccessGuard: No user or tenant context found');
      throw new ForbiddenException('Unauthorized access');
    }

    if (!fileId) {
      this.logger.warn('FileAccessGuard: No file ID provided');
      throw new ForbiddenException('File ID is required');
    }

    // Verify file access
    const hasAccess = await this.fileService.verifyFileAccess(fileId, tenantId, user.id);

    if (!hasAccess) {
      this.logger.warn(`FileAccessGuard: User ${user.id} denied access to file ${fileId}`);
      throw new NotFoundException('File not found or access denied');
    }

    this.logger.debug(`FileAccessGuard: User ${user.id} granted access to file ${fileId}`);
    return true;
  }
}
