import { ExceptionFilter, Catch, ArgumentsHost, HttpException, HttpStatus, Logger } from '@nestjs/common';
import { Request, Response } from 'express';

/**
 * HttpExceptionFilter
 * Global exception filter that handles all exceptions
 * Provides consistent error response format and logs raw exception details
 */
@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let error = 'Internal server error';
    let message = 'Internal server error';
    let code: string | undefined;

    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const exceptionResponse = exception.getResponse();

      if (typeof exceptionResponse === 'string') {
        message = exceptionResponse;
        error = this.mapStatusToError(status);
      } else if (typeof exceptionResponse === 'object' && exceptionResponse !== null) {
        const responseObj = exceptionResponse as Record<string, unknown>;

        // message can be string or array (validation errors)
        if (Array.isArray(responseObj.message)) {
          message = responseObj.message.join('; ');
        } else if (typeof responseObj.message === 'string') {
          message = responseObj.message;
        }

        // prefer explicit "error" field if present
        if (typeof responseObj.error === 'string') {
          error = responseObj.error;
        } else {
          error = this.mapStatusToError(status);
        }

        // Machine-readable code (e.g. entitlement errors: LIMIT_PROJECTS) so the
        // client can map a blocked action to the right upgrade message.
        if (typeof responseObj.code === 'string') {
          code = responseObj.code;
        }
      } else {
        error = this.mapStatusToError(status);
        message = this.mapStatusToError(status);
      }
    } else if (exception instanceof Error) {
      message = exception.message;
      error = this.mapStatusToError(status);
      this.logger.error(`Unhandled exception: ${exception.message}`, exception.stack);
    }

    const errorResponse = {
      success: false,
      message,
      error,
      statusCode: status,
      ...(code ? { code } : {}),
      timestamp: new Date().toISOString(),
      path: request.url,
    };

    // 🔑 Log raw exception details for debugging
    this.logger.error(`Exception caught at ${request.method} ${request.url}`, (exception as any).stack);
    this.logger.error(`Raw exception object: ${JSON.stringify(exception, null, 2)}`);

    // Log formatted error response
    if (status >= HttpStatus.INTERNAL_SERVER_ERROR) {
      this.logger.error(`Response: ${JSON.stringify(errorResponse)}`);
    } else {
      this.logger.warn(`Response: ${JSON.stringify(errorResponse)}`);
    }

    response.status(status).json(errorResponse);
  }

  /**
   * Map status codes to appropriate error names
   */
  private mapStatusToError(status: number): string {
    switch (status) {
      case HttpStatus.BAD_REQUEST:
        return 'Bad Request';
      case HttpStatus.UNAUTHORIZED:
        return 'Unauthorized';
      case HttpStatus.FORBIDDEN:
        return 'Forbidden';
      case HttpStatus.NOT_FOUND:
        return 'Not Found';
      case HttpStatus.CONFLICT:
        return 'Conflict';
      case HttpStatus.TOO_MANY_REQUESTS:
        return 'Too Many Requests';
      case HttpStatus.SERVICE_UNAVAILABLE:
        return 'Service Unavailable';
      case HttpStatus.INTERNAL_SERVER_ERROR:
      default:
        return 'Internal server error';
    }
  }
}
