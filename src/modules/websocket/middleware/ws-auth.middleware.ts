import { Socket } from 'socket.io';
import { verify } from 'jsonwebtoken';
import { ConfigService } from '@nestjs/config';
import { Logger } from '@nestjs/common';
import { JwtPayload } from '../../../common/interfaces/jwt-payload.interface';

/**
 * WebSocket authentication middleware
 * Validates JWT token from handshake and attaches user data to socket
 */
export class WsAuthMiddleware {
  private readonly logger = new Logger(WsAuthMiddleware.name);

  constructor(private readonly configService: ConfigService) {}

  /**
   * Middleware function to authenticate WebSocket connections
   */
  use(socket: Socket, next: (err?: Error) => void) {
    try {
      // Extract token from auth object or query params
      const token = socket.handshake.auth?.token || socket.handshake.query?.token;

      if (!token) {
        this.logger.warn(`WebSocket connection rejected: No token provided`);
        return next(new Error('Authentication error: No token provided'));
      }

      // Verify JWT token
      const jwtSecret = this.configService.get<string>('JWT_SECRET');
      if (!jwtSecret) {
        throw new Error('JWT_SECRET not configured');
      }
      const decoded = verify(token as string, jwtSecret) as JwtPayload;

      // Attach user data to socket
      socket.data.user = {
        id: decoded.id,
        tenantId: decoded.tenantId,
        email: decoded.email,
        role: decoded.role,
      };

      this.logger.log(`WebSocket authenticated: userId=${decoded.id}, tenantId=${decoded.tenantId}`);

      next();
    } catch (error) {
      this.logger.error(`WebSocket authentication failed: ${error.message}`);
      next(new Error('Authentication error: Invalid token'));
    }
  }
}
