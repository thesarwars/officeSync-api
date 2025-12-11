/**
 * JWT Payload Interface
 * Represents the decoded JWT token payload for authenticated users
 */
export interface JwtPayload {
  /**
   * User UUID
   */
  id: string;

  /**
   * Tenant UUID
   */
  tenantId: string;

  /**
   * User email
   */
  email: string;

  /**
   * User role within the tenant
   */
  role: 'owner' | 'admin' | 'manager' | 'member';

  /**
   * Microsoft user ID
   */
  msUserId: string;

  /**
   * Display name
   */
  displayName: string;

  /**
   * Token issued at (Unix timestamp)
   */
  iat?: number;

  /**
   * Token expiration (Unix timestamp)
   */
  exp?: number;
}
