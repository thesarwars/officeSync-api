import { randomBytes, createCipheriv, createDecipheriv, createHmac, scryptSync, timingSafeEqual } from 'crypto';

/**
 * Crypto Utility
 * Centralized encryption/decryption functions to avoid code duplication
 */
export class CryptoUtil {
  /**
   * Generate encryption key from secret using scrypt
   */
  static generateKey(secret: string): Buffer {
    return scryptSync(secret, 'salt', 32);
  }

  /**
   * Encrypt string data
   * @param data - Data to encrypt
   * @param key - Encryption key (32 bytes)
   * @returns Encrypted string with IV prepended (format: iv:encryptedData)
   */
  static encrypt(data: string, key: Buffer): string {
    const iv = randomBytes(16);
    const cipher = createCipheriv('aes-256-cbc', key, iv);
    let encrypted = cipher.update(data, 'utf8', 'hex');
    encrypted += cipher.final('hex');
    return iv.toString('hex') + ':' + encrypted;
  }

  /**
   * Decrypt string data
   * @param encryptedData - Encrypted data with IV (format: iv:encryptedData)
   * @param key - Encryption key (32 bytes)
   * @returns Decrypted string
   */
  static decrypt(encryptedData: string, key: Buffer): string {
    const parts = encryptedData.split(':');
    const iv = Buffer.from(parts[0], 'hex');
    const encrypted = parts[1];
    const decipher = createDecipheriv('aes-256-cbc', key, iv);
    let decrypted = decipher.update(encrypted, 'hex', 'utf8');
    decrypted += decipher.final('utf8');
    return decrypted;
  }

  /**
   * Generate random token
   * @param length - Length in bytes (default: 16)
   * @returns Hex string
   */
  static generateRandomToken(length: number = 16): string {
    return randomBytes(length).toString('hex');
  }

  /**
   * Compute an HMAC-SHA256 tag over data
   * @param data - Payload to authenticate
   * @param secret - Shared secret
   * @returns Hex-encoded tag
   */
  static hmac(data: string, secret: string): string {
    return createHmac('sha256', secret).update(data).digest('hex');
  }

  /**
   * Verify an HMAC-SHA256 tag in constant time
   * @param data - Payload the tag should authenticate
   * @param tag - Tag supplied by the caller
   * @param secret - Shared secret
   * @returns Whether the tag is valid for this data
   */
  static verifyHmac(data: string, tag: string, secret: string): boolean {
    const expected = Buffer.from(this.hmac(data, secret), 'utf8');
    const actual = Buffer.from(tag, 'utf8');

    // timingSafeEqual throws on a length mismatch, which is itself a mismatch.
    if (expected.length !== actual.length) return false;

    return timingSafeEqual(expected, actual);
  }
}
