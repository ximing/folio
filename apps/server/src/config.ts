import { config as loadEnv } from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const serverRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Test runs load only .env.test so dev/prod credentials never leak into tests.
loadEnv({
  path:
    process.env.NODE_ENV === 'test'
      ? [path.join(serverRoot, '.env.test')]
      : [
          path.join(serverRoot, `.env.${process.env.NODE_ENV ?? 'development'}`),
          path.join(serverRoot, '.env'),
        ],
});

// Remote PG may try GSSAPI encryption and fail; node-pg honors this libpq env.
process.env.PGGSSENCMODE ??= 'disable';

const boolEnum = z.enum(['true', 'false']).transform((value) => value === 'true');

const blankToUndef = (value: unknown) =>
  typeof value === 'string' && value.trim() === '' ? undefined : value;

const optionalUrl = z.preprocess(blankToUndef, z.string().url().optional());
const optionalNonEmpty = z.preprocess(blankToUndef, z.string().min(1).optional());

export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3026),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),

  PG_HOST: z.string().min(1),
  PG_PORT: z.coerce.number().int().positive().default(5432),
  PG_USER: z.string().min(1),
  PG_PASSWORD: z.string().min(1),
  PG_DATABASE: z.string().min(1),
  PG_SSL: boolEnum.default('false'),

  TRANSLATION_ENCRYPTION_KEY: z.preprocess(blankToUndef, z.string().min(32).optional()),
  JWT_SECRET: z.string().min(32),
  COOKIE_SECRET: z.string().min(32),
  ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().positive().default(900),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().positive().default(30),

  WEB_ORIGIN: z.string().url().default('http://localhost:5197'),
  DATA_DIR: z.string().min(1).default('/tmp/folio-dev-data'),

  REGISTRATION_ENABLED: boolEnum.default('true'),
  OIDC_ISSUER: optionalNonEmpty,
  OIDC_CLIENT_ID: optionalNonEmpty,
  OIDC_CLIENT_SECRET: optionalNonEmpty,
  OIDC_REDIRECT_URI: optionalNonEmpty,
  OIDC_AUDIENCE: optionalNonEmpty,
  OIDC_SCOPES: optionalNonEmpty,
  OIDC_ADMIN_USER: optionalNonEmpty,
  OIDC_ADMIN_PASSWORD: optionalNonEmpty,

  ATTACHMENT_S3_ENDPOINT: optionalUrl,
  ATTACHMENT_S3_REGION: optionalNonEmpty,
  ATTACHMENT_S3_BUCKET: optionalNonEmpty,
  ATTACHMENT_S3_ACCESS_KEY_ID: optionalNonEmpty,
  ATTACHMENT_S3_SECRET_ACCESS_KEY: optionalNonEmpty,
  ATTACHMENT_S3_FORCE_PATH_STYLE: z.preprocess(blankToUndef, boolEnum.optional()),
  ATTACHMENT_S3_IS_PUBLIC: boolEnum.default('false'),

  BOOK_STORAGE_DRIVER: z.enum(['local', 's3']).default('local'),
  BOOK_S3_ENDPOINT: optionalUrl,
  BOOK_S3_REGION: optionalNonEmpty,
  BOOK_S3_BUCKET: optionalNonEmpty,
  BOOK_S3_ACCESS_KEY_ID: optionalNonEmpty,
  BOOK_S3_SECRET_ACCESS_KEY: optionalNonEmpty,
  BOOK_S3_FORCE_PATH_STYLE: z.preprocess(blankToUndef, boolEnum.default('false')),
  BOOK_CACHE_MAX_GB: z.coerce.number().min(1).max(500).default(30),
  CATALOG_MAX_STORAGE_GB: z.preprocess(blankToUndef, z.coerce.number().finite().positive().optional()),

  BOOK_MAX_FILE_BYTES: z.coerce
    .number()
    .int()
    .positive()
    .default(100 * 1024 * 1024),
  WORKER_POLL_MS: z.coerce.number().int().positive().default(2000),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(16).default(8),
  SOURCE_PROXY_URL: optionalUrl,
  SYNC_AUTO_REFRESH_ENABLED: boolEnum.default('false'),
  SYNC_AUTO_REPAIR_ENABLED: boolEnum.default('false'),
  SYNC_AUTO_REFRESH_INTERVAL_MS: z.coerce.number().int().min(10000).max(3600000).default(60000),
  SYNC_AUTO_REFRESH_BATCH_SIZE: z.coerce.number().int().min(1).max(32).default(4),
  SYNC_DEFAULT_MAX_RETRIES: z.coerce.number().int().min(0).max(10).default(3),
  SYNC_DISK_MIN_FREE_GB: z.coerce.number().min(1).max(500).default(15),
  CATALOG_CRAWL_INTERVAL_MS: z.coerce.number().int().min(1000).max(300000).default(15000),
  CATALOG_FEED_BUFFER_PER_GROUP: z.coerce.number().int().min(1).max(100).default(12),
  CATALOG_DISCOVER_BUFFER_PER_SOURCE: z.coerce.number().int().min(20).max(2000).default(150),

  GITHUB_RELEASES_REPO: optionalNonEmpty,
  GITHUB_RELEASES_TOKEN: optionalNonEmpty,
  ANDROID_RELEASE_MIN_VERSION_CODE: z.preprocess(
    blankToUndef,
    z.coerce.number().int().positive().optional(),
  ),
}).superRefine((value, ctx) => {
  if (value.BOOK_STORAGE_DRIVER !== 's3') return;
  for (const key of [
    'BOOK_S3_ENDPOINT', 'BOOK_S3_REGION', 'BOOK_S3_BUCKET',
    'BOOK_S3_ACCESS_KEY_ID', 'BOOK_S3_SECRET_ACCESS_KEY',
  ] as const) {
    if (!value[key]) {
      ctx.addIssue({ code: 'custom', path: [key], message: 'Required for S3 book storage' });
    }
  }
});

export const config = envSchema.parse(process.env);
export type Config = z.infer<typeof envSchema>;
