import { validateEnvironment } from './env.validation';

/**
 * Minimal set of environment variables that satisfies every *required* field in envSchema.
 * Individual tests layer overrides on top via `validConfig({...})`.
 */
function validConfig(overrides: Record<string, string> = {}): Record<string, string> {
  return {
    PORT: '4000',
    CLIENT_URL: 'http://localhost:3000',
    API_URL: 'http://localhost:4000',
    JWT_SECRET: 'a'.repeat(32),
    TOKEN_ENCRYPTION_SECRET: 'b'.repeat(32),
    DB_PORT: '5432',
    DB_USER: 'officesync',
    DB_PASSWORD: 'officesync',
    DB_NAME: 'officesync',
    MS_CLIENT_ID: 'ms-client-id',
    MS_CLIENT_SECRET: 'ms-client-secret',
    MS_REDIRECT_URI: 'http://localhost:4000/auth/callback',
    MS_INTEGRATION_REDIRECT_URI: 'http://localhost:4000/integrations/callback',
    EMAIL_FROM: 'noreply@officesync.dev',
    ...overrides,
  };
}

describe('envSchema / validateEnvironment', () => {
  it('parses a valid configuration with no back-office secrets set', () => {
    expect(() => validateEnvironment(validConfig())).not.toThrow();
  });

  it('parses a valid configuration with distinct back-office secrets set', () => {
    const config = validConfig({
      JWT_REFRESH_SECRET: 'refresh'.repeat(6),
      BACKOFFICE_JWT_SECRET: 'c'.repeat(32),
      BACKOFFICE_REFRESH_SECRET: 'd'.repeat(32),
    });

    const parsed = validateEnvironment(config);
    expect(parsed.BACKOFFICE_JWT_SECRET).toBe('c'.repeat(32));
    expect(parsed.BACKOFFICE_REFRESH_SECRET).toBe('d'.repeat(32));
  });

  it('defaults the back-office knobs added by STORY-037', () => {
    const parsed = validateEnvironment(validConfig());

    expect(parsed.BACKOFFICE_JWT_EXPIRES_IN).toBe('8h');
    expect(parsed.BACKOFFICE_REFRESH_EXPIRES_IN).toBe('1d');
    expect(parsed.BACKOFFICE_LOGIN_MAX_ATTEMPTS).toBe(5);
    expect(parsed.BACKOFFICE_LOCK_MINUTES).toBe(15);
  });

  it('fails boot when BACKOFFICE_JWT_SECRET equals JWT_SECRET', () => {
    const secret = 'shared-secret-min-32-characters-long-abc';
    const config = validConfig({ JWT_SECRET: secret, BACKOFFICE_JWT_SECRET: secret });

    expect(() => validateEnvironment(config)).toThrow(
      /BACKOFFICE_JWT_SECRET must not equal JWT_SECRET \(ADR-001 requires isolated signing secrets\)/,
    );
  });

  it('fails boot when BACKOFFICE_REFRESH_SECRET equals JWT_REFRESH_SECRET', () => {
    const secret = 'shared-refresh-secret-min-32-characters-x';
    const config = validConfig({ JWT_REFRESH_SECRET: secret, BACKOFFICE_REFRESH_SECRET: secret });

    expect(() => validateEnvironment(config)).toThrow(
      /BACKOFFICE_REFRESH_SECRET must not equal JWT_REFRESH_SECRET \(ADR-001 requires isolated signing secrets\)/,
    );
  });

  it('fails boot when BACKOFFICE_JWT_SECRET equals BACKOFFICE_REFRESH_SECRET', () => {
    const secret = 'shared-backoffice-secret-min-32-characters';
    const config = validConfig({ BACKOFFICE_JWT_SECRET: secret, BACKOFFICE_REFRESH_SECRET: secret });

    expect(() => validateEnvironment(config)).toThrow(/BACKOFFICE_JWT_SECRET must not equal BACKOFFICE_REFRESH_SECRET/);
  });

  it('tolerates an absent BACKOFFICE_JWT_SECRET even when BACKOFFICE_REFRESH_SECRET is set', () => {
    const config = validConfig({ BACKOFFICE_REFRESH_SECRET: 'e'.repeat(32) });

    expect(() => validateEnvironment(config)).not.toThrow();
  });

  it('tolerates an absent BACKOFFICE_REFRESH_SECRET even when BACKOFFICE_JWT_SECRET is set', () => {
    const config = validConfig({ BACKOFFICE_JWT_SECRET: 'f'.repeat(32) });

    expect(() => validateEnvironment(config)).not.toThrow();
  });
});
