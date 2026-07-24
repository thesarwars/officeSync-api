import {
  Controller,
  Post,
  Get,
  Patch,
  Delete,
  Param,
  Query,
  Body,
  UseGuards,
  UseInterceptors,
  UploadedFile,
  Req,
  Res,
  Logger,
  ParseFilePipe,
  MaxFileSizeValidator,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiTags, ApiOperation, ApiResponse, ApiConsumes, ApiBody, ApiBearerAuth } from '@nestjs/swagger';
import type { Response } from 'express';
import { FileService } from './file.service';
import { FileQueryDto } from './dto/file-query.dto';
import { FileResponseDto } from './dto/file-response.dto';
import { RenameFileDto } from './dto/rename-file.dto';
import { FileAccessGuard } from './guards/file-access.guard';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import { JwtPayload } from '../../common/interfaces/jwt-payload.interface';
import { GuestReadable } from '../../common/decorators';

@ApiTags('Files')
@ApiBearerAuth()
@Controller('files')
@UseGuards(JwtAuthGuard, TenantGuard)
export class FileController {
  private readonly logger = new Logger(FileController.name);

  constructor(private readonly service: FileService) {}

  @Post('upload')
  @ApiOperation({
    summary: 'Upload a file',
    description:
      'Upload a file immediately. Resource IDs (projectId, taskId, chatId, projectUpdateId) are optional and can be linked later using the /files/:id/link endpoint. This allows uploading files during resource creation.',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: {
        file: {
          type: 'string',
          format: 'binary',
        },
        source: {
          type: 'string',
          enum: ['project', 'task', 'chat', 'project_update', 'other'],
          description: 'Source of the file (project, task, chat, project_update, or other)',
        },
        projectId: {
          type: 'string',
          format: 'uuid',
          description: 'Optional: Project ID to link with projects immediately',
        },
        taskId: {
          type: 'string',
          format: 'uuid',
          description: 'Optional: Task ID to link with tasks immediately',
        },
        chatId: {
          type: 'string',
          format: 'uuid',
          description: 'Optional: Chat ID to link with chats immediately',
        },
        projectUpdateId: {
          type: 'string',
          format: 'uuid',
          description: 'Optional: Project Update ID to link with project updates immediately',
        },
      },
    },
  })
  @ApiResponse({ status: 201, description: 'File uploaded successfully', type: FileResponseDto })
  @ApiResponse({ status: 400, description: 'Bad request - invalid file or parameters' })
  @UseInterceptors(FileInterceptor('file'))
  async uploadFile(
    @UploadedFile() file: Express.Multer.File,
    @Body('source') source: 'project' | 'task' | 'chat' | 'project_update' | 'other' = 'other',
    @Body('projectId') projectId?: string,
    @Body('taskId') taskId?: string,
    @Body('chatId') chatId?: string,
    @Body('projectUpdateId') projectUpdateId?: string,
    @Req() req?: any,
  ): Promise<FileResponseDto> {
    const user: JwtPayload = req.user;
    const tenantId: string = req.tenantId;

    return this.service.uploadFile(file, tenantId, user.id, source, projectId, taskId, chatId, projectUpdateId);
  }

  @Get()
  @ApiOperation({ summary: 'List files with optional filters' })
  @ApiResponse({ status: 200, description: 'Files retrieved successfully' })
  async listFiles(@Query() query: FileQueryDto, @Req() req: any): Promise<{ files: FileResponseDto[]; total: number }> {
    const tenantId: string = req.tenantId;
    return this.service.listFiles(query, tenantId);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get file metadata by ID' })
  @ApiResponse({ status: 200, description: 'File retrieved successfully', type: FileResponseDto })
  @ApiResponse({ status: 404, description: 'File not found' })
  @UseGuards(FileAccessGuard)
  @GuestReadable({ scope: 'file' })
  async getFile(@Param('id') id: string, @Req() req: any): Promise<FileResponseDto> {
    const tenantId: string = req.tenantId;
    return this.service.getFile(id, tenantId);
  }

  @Get(':id/download')
  @ApiOperation({ summary: 'Download file' })
  @ApiResponse({ status: 200, description: 'File download initiated' })
  @ApiResponse({ status: 404, description: 'File not found' })
  @UseGuards(FileAccessGuard)
  @GuestReadable({ scope: 'file' })
  async downloadFile(@Param('id') id: string, @Req() req: any, @Res() res: Response): Promise<void> {
    const tenantId: string = req.tenantId;
    const { stream, file } = await this.service.downloadFile(id, tenantId);

    // Set headers for file download
    res.setHeader('Content-Type', file.mimeType);
    res.setHeader('Content-Disposition', `attachment; filename="${file.originalName || 'download'}"`);
    res.setHeader('Content-Length', file.sizeBytes.toString());

    // Pipe the file stream to response
    stream.pipe(res);
  }

  @Get(':id/view')
  @ApiOperation({ summary: 'View file inline (for images, PDFs, etc.)' })
  @ApiResponse({ status: 200, description: 'File view initiated' })
  @ApiResponse({ status: 404, description: 'File not found' })
  @UseGuards(FileAccessGuard)
  @GuestReadable({ scope: 'file' })
  async viewFile(@Param('id') id: string, @Req() req: any, @Res() res: Response): Promise<void> {
    const tenantId: string = req.tenantId;
    const { stream, file } = await this.service.downloadFile(id, tenantId);

    // Set headers for inline viewing
    res.setHeader('Content-Type', file.mimeType);
    res.setHeader('Content-Disposition', `inline; filename="${file.originalName || 'view'}"`);
    res.setHeader('Content-Length', file.sizeBytes.toString());

    // Pipe the file stream to response
    stream.pipe(res);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Rename file' })
  @ApiResponse({ status: 200, description: 'File renamed successfully', type: FileResponseDto })
  @ApiResponse({ status: 404, description: 'File not found' })
  @UseGuards(FileAccessGuard)
  async renameFile(
    @Param('id') id: string,
    @Body() renameDto: RenameFileDto,
    @Req() req: any,
  ): Promise<FileResponseDto> {
    const tenantId: string = req.tenantId;
    return this.service.renameFile(id, tenantId, renameDto.originalName);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Delete file (soft delete)' })
  @ApiResponse({ status: 200, description: 'File deleted successfully' })
  @ApiResponse({ status: 404, description: 'File not found' })
  @UseGuards(FileAccessGuard)
  async deleteFile(@Param('id') id: string, @Req() req: any): Promise<{ message: string }> {
    const tenantId: string = req.tenantId;
    await this.service.deleteFile(id, tenantId);
    return { message: 'File deleted successfully' };
  }
}
