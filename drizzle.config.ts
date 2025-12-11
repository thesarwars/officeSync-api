import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  schema: './src/schema.ts',
  out: './drizzle',
  dialect: 'postgresql',
  dbCredentials: {
    host: process.env.DB_HOST || 'localhost',
    port: parseInt(process.env.DB_PORT || '5432'),
    user: process.env.DB_USER || 'officesync',
    password: process.env.DB_PASSWORD || 'officesync',
    database: process.env.DB_NAME || 'officesync',
    ssl: process.env.DB_SSL === 'true',
  },
});
