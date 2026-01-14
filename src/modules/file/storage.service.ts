import { Injectable, Logger, InternalServerErrorException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  HeadObjectCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { createReadStream, createWriteStream, existsSync, mkdirSync, unlinkSync } from 'fs';
import { join } from 'path';
import { Readable } from 'stream';
import { EnvironmentVariables } from '../../config/env.validation';

/**
 * Storage service providing abstraction for local and S3-compatible storage
 */
@Injectable()
export class StorageService {
  private readonly logger = new Logger(StorageService.name);
  private storageMode: 'local' | 's3';
  private localBasePath: string;
  private s3Client?: S3Client;
  private s3Bucket?: string;

  constructor(private readonly configService: ConfigService<EnvironmentVariables>) {
    this.storageMode = this.configService.get('STORAGE_MODE', { infer: true }) || 'local';
    this.localBasePath = this.configService.get('STORAGE_LOCAL_BASE_PATH', { infer: true }) || './public/uploads';

    if (this.storageMode === 's3') {
      this.initializeS3Client();
    } else {
      this.ensureLocalBasePath();
    }

    this.logger.log(`Storage mode: ${this.storageMode}`);
  }

  /**
   * Initialize S3 client for S3 storage mode
   */
  private initializeS3Client(): void {
    const endpoint = this.configService.get('S3_ENDPOINT', { infer: true });
    const region = this.configService.get('S3_REGION', { infer: true });
    const accessKeyId = this.configService.get('S3_ACCESS_KEY_ID', { infer: true });
    const secretAccessKey = this.configService.get('S3_SECRET_ACCESS_KEY', { infer: true });
    const forcePathStyle = this.configService.get('S3_USE_PATH_STYLE', { infer: true });

    if (!endpoint || !accessKeyId || !secretAccessKey) {
      throw new Error('S3 credentials are required when STORAGE_MODE=s3');
    }

    this.s3Bucket = this.configService.get('S3_BUCKET', { infer: true });
    if (!this.s3Bucket) {
      throw new Error('S3_BUCKET is required when STORAGE_MODE=s3');
    }

    this.s3Client = new S3Client({
      endpoint,
      region,
      credentials: {
        accessKeyId,
        secretAccessKey,
      },
      forcePathStyle,
    });

    this.logger.log(`S3 client initialized with endpoint: ${endpoint}`);
  }

  /**
   * Ensure local base path exists
   */
  private ensureLocalBasePath(): void {
    if (!existsSync(this.localBasePath)) {
      mkdirSync(this.localBasePath, { recursive: true });
      this.logger.log(`Created local storage directory: ${this.localBasePath}`);
    }
  }

  /**
   * Upload file to storage
   * @param buffer File buffer
   * @param key File key (path within bucket)
   * @param bucket Bucket name (or folder for local storage)
   * @param mimeType MIME type of the file
   * @returns Full storage path/key
   */
  async uploadFile(buffer: Buffer, key: string, bucket: string, mimeType: string): Promise<string> {
    if (this.storageMode === 's3') {
      return this.uploadToS3(buffer, key, bucket, mimeType);
    } else {
      return this.uploadToLocal(buffer, key, bucket);
    }
  }

  /**
   * Upload file to S3
   */
  private async uploadToS3(buffer: Buffer, key: string, bucket: string, mimeType: string): Promise<string> {
    const fullKey = `${bucket}/${key}`;

    try {
      const command = new PutObjectCommand({
        Bucket: this.s3Bucket!,
        Key: fullKey,
        Body: buffer,
        ContentType: mimeType,
      });

      await this.s3Client!.send(command);
      this.logger.debug(`File uploaded to S3: ${fullKey}`);
      return fullKey;
    } catch (error) {
      this.logger.error(`Failed to upload file to S3: ${error.message}`, error.stack);
      throw new InternalServerErrorException('Failed to upload file');
    }
  }

  /**
   * Upload file to local storage
   */
  private async uploadToLocal(buffer: Buffer, key: string, bucket: string): Promise<string> {
    const bucketPath = join(this.localBasePath, bucket);
    const filePath = join(bucketPath, key);

    try {
      // Ensure bucket directory exists
      if (!existsSync(bucketPath)) {
        mkdirSync(bucketPath, { recursive: true });
      }

      // Write file
      return new Promise((resolve, reject) => {
        const writeStream = createWriteStream(filePath);
        writeStream.write(buffer);
        writeStream.end();

        writeStream.on('finish', () => {
          this.logger.debug(`File uploaded to local storage: ${filePath}`);
          resolve(`${bucket}/${key}`);
        });

        writeStream.on('error', (error) => {
          this.logger.error(`Failed to write file locally: ${error.message}`, error.stack);
          reject(new InternalServerErrorException('Failed to upload file'));
        });
      });
    } catch (error) {
      this.logger.error(`Failed to upload file locally: ${error.message}`, error.stack);
      throw new InternalServerErrorException('Failed to upload file');
    }
  }

  /**
   * Download file from storage
   * @param key File key (path within bucket)
   * @param bucket Bucket name (or folder for local storage)
   * @returns File stream
   */
  async downloadFile(key: string, bucket: string): Promise<Readable> {
    if (this.storageMode === 's3') {
      return this.downloadFromS3(key, bucket);
    } else {
      return this.downloadFromLocal(key, bucket);
    }
  }

  /**
   * Download file from S3
   */
  private async downloadFromS3(key: string, bucket: string): Promise<Readable> {
    const fullKey = `${bucket}/${key}`;

    try {
      const command = new GetObjectCommand({
        Bucket: this.s3Bucket!,
        Key: fullKey,
      });

      const response = await this.s3Client!.send(command);
      this.logger.debug(`File downloaded from S3: ${fullKey}`);
      return response.Body as Readable;
    } catch (error) {
      this.logger.error(`Failed to download file from S3: ${error.message}`, error.stack);
      throw new InternalServerErrorException('Failed to download file');
    }
  }

  /**
   * Download file from local storage
   */
  private async downloadFromLocal(key: string, bucket: string): Promise<Readable> {
    const filePath = join(this.localBasePath, bucket, key);

    if (!existsSync(filePath)) {
      throw new InternalServerErrorException('File not found');
    }

    try {
      const stream = createReadStream(filePath);
      this.logger.debug(`File downloaded from local storage: ${filePath}`);
      return stream;
    } catch (error) {
      this.logger.error(`Failed to read file locally: ${error.message}`, error.stack);
      throw new InternalServerErrorException('Failed to download file');
    }
  }

  /**
   * Delete file from storage
   * @param key File key (path within bucket)
   * @param bucket Bucket name (or folder for local storage)
   */
  async deleteFile(key: string, bucket: string): Promise<void> {
    if (this.storageMode === 's3') {
      await this.deleteFromS3(key, bucket);
    } else {
      await this.deleteFromLocal(key, bucket);
    }
  }

  /**
   * Delete file from S3
   */
  private async deleteFromS3(key: string, bucket: string): Promise<void> {
    const fullKey = `${bucket}/${key}`;

    try {
      const command = new DeleteObjectCommand({
        Bucket: this.s3Bucket!,
        Key: fullKey,
      });

      await this.s3Client!.send(command);
      this.logger.debug(`File deleted from S3: ${fullKey}`);
    } catch (error) {
      this.logger.error(`Failed to delete file from S3: ${error.message}`, error.stack);
      throw new InternalServerErrorException('Failed to delete file');
    }
  }

  /**
   * Delete file from local storage
   */
  private async deleteFromLocal(key: string, bucket: string): Promise<void> {
    const filePath = join(this.localBasePath, bucket, key);

    if (!existsSync(filePath)) {
      this.logger.warn(`File not found for deletion: ${filePath}`);
      return;
    }

    try {
      unlinkSync(filePath);
      this.logger.debug(`File deleted from local storage: ${filePath}`);
    } catch (error) {
      this.logger.error(`Failed to delete file locally: ${error.message}`, error.stack);
      throw new InternalServerErrorException('Failed to delete file');
    }
  }

  /**
   * Check if file exists in storage
   * @param key File key (path within bucket)
   * @param bucket Bucket name (or folder for local storage)
   * @returns True if file exists
   */
  async fileExists(key: string, bucket: string): Promise<boolean> {
    if (this.storageMode === 's3') {
      return this.fileExistsInS3(key, bucket);
    } else {
      return this.fileExistsLocally(key, bucket);
    }
  }

  /**
   * Check if file exists in S3
   */
  private async fileExistsInS3(key: string, bucket: string): Promise<boolean> {
    const fullKey = `${bucket}/${key}`;

    try {
      const command = new HeadObjectCommand({
        Bucket: this.s3Bucket!,
        Key: fullKey,
      });

      await this.s3Client!.send(command);
      return true;
    } catch (error) {
      if (error.name === 'NotFound') {
        return false;
      }
      throw error;
    }
  }

  /**
   * Check if file exists locally
   */
  private async fileExistsLocally(key: string, bucket: string): Promise<boolean> {
    const filePath = join(this.localBasePath, bucket, key);
    return existsSync(filePath);
  }

  /**
   * Generate signed URL for file access (S3 mode only)
   * @param key File key (path within bucket)
   * @param bucket Bucket name
   * @param expiresIn Expiration time in seconds
   * @returns Signed URL
   */
  async getSignedUrl(key: string, bucket: string, expiresIn: number = 3600): Promise<string> {
    if (this.storageMode !== 's3') {
      throw new Error('Signed URLs are only available in S3 mode');
    }

    const fullKey = `${bucket}/${key}`;

    try {
      const command = new GetObjectCommand({
        Bucket: this.s3Bucket!,
        Key: fullKey,
      });

      const signedUrl = await getSignedUrl(this.s3Client!, command, { expiresIn });
      this.logger.debug(`Generated signed URL for: ${fullKey}`);
      return signedUrl;
    } catch (error) {
      this.logger.error(`Failed to generate signed URL: ${error.message}`, error.stack);
      throw new InternalServerErrorException('Failed to generate signed URL');
    }
  }

  /**
   * Get public URL for file
   * Returns authenticated API endpoint URL for local storage
   * Returns S3 URL for S3 storage
   * @param fileId File ID from database
   * @returns Shareable URL
   */
  getPublicUrl(fileId: string): string {
    if (this.storageMode === 's3') {
      // For S3, this would need the full key - consider using signed URLs instead
      // This is a placeholder and should be updated based on your S3 configuration
      throw new Error('S3 public URL generation requires file key. Use getSignedUrl instead.');
    } else {
      // For local storage, return the authenticated view endpoint
      const baseUrl =
        this.configService.get('API_URL', { infer: true })?.replace(/\/+$/, '') || 'http://localhost:3000';
      return `${baseUrl}/files/${fileId}/view`;
    }
  }
}
