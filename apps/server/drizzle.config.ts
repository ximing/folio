import { config as loadEnv } from 'dotenv';
import { defineConfig } from 'drizzle-kit';

loadEnv({
  path:
    process.env.NODE_ENV === 'test'
      ? ['.env.test']
      : [`.env.${process.env.NODE_ENV ?? 'development'}`, '.env'],
});

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema.ts',
  out: './drizzle',
  dbCredentials: {
    host: process.env.PG_HOST ?? '127.0.0.1',
    port: Number(process.env.PG_PORT ?? 5432),
    user: process.env.PG_USER ?? 'folio_user',
    password: process.env.PG_PASSWORD ?? 'change-me',
    database: process.env.PG_DATABASE ?? 'folio_test',
    ssl: process.env.PG_SSL === 'true',
  },
});
