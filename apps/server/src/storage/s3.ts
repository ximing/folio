import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { randomUUID } from 'node:crypto';
import { config } from '../config.js';
import { AppError } from '../errors.js';

export const COVER_MAX_BYTES = 10 * 1024 * 1024;
export const COVER_PUT_TTL_SEC = 15 * 60;
export const COVER_GET_TTL_SEC = 3600;

export const COVER_MIME_TO_EXT = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
} as const;

export type CoverMime = keyof typeof COVER_MIME_TO_EXT;
export type CoverExt = (typeof COVER_MIME_TO_EXT)[CoverMime];

const COVER_KEY_FILE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$/i;

type StorageConfig = {
  endpoint: string;
  region: string;
  bucket: string;
  accessKey: string;
  secretKey: string;
  forcePathStyle: boolean;
};

let cached: { cfg: StorageConfig; client: S3Client } | null = null;

function readStorageConfig(): StorageConfig | null {
  const endpoint = config.ATTACHMENT_S3_ENDPOINT;
  const region = config.ATTACHMENT_S3_REGION;
  const bucket = config.ATTACHMENT_S3_BUCKET;
  const accessKey = config.ATTACHMENT_S3_ACCESS_KEY_ID;
  const secretKey = config.ATTACHMENT_S3_SECRET_ACCESS_KEY;
  if (!endpoint || !region || !bucket || !accessKey || !secretKey) return null;
  return {
    endpoint,
    region,
    bucket,
    accessKey,
    secretKey,
    forcePathStyle: config.ATTACHMENT_S3_FORCE_PATH_STYLE ?? true,
  };
}

export function isStorageConfigured(): boolean {
  return readStorageConfig() !== null;
}

function requireStorageConfig(): StorageConfig {
  const cfg = readStorageConfig();
  if (!cfg) throw AppError.of(503, 'STORAGE_NOT_CONFIGURED');
  return cfg;
}

function getClient(): { cfg: StorageConfig; client: S3Client } {
  const cfg = requireStorageConfig();
  if (
    cached &&
    cached.cfg.endpoint === cfg.endpoint &&
    cached.cfg.region === cfg.region &&
    cached.cfg.bucket === cfg.bucket &&
    cached.cfg.accessKey === cfg.accessKey &&
    cached.cfg.secretKey === cfg.secretKey &&
    cached.cfg.forcePathStyle === cfg.forcePathStyle
  ) {
    return cached;
  }
  const client = new S3Client({
    region: cfg.region,
    endpoint: cfg.endpoint,
    forcePathStyle: cfg.forcePathStyle,
    credentials: {
      accessKeyId: cfg.accessKey,
      secretAccessKey: cfg.secretKey,
    },
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });
  cached = { cfg, client };
  return cached;
}

export function normalizeMime(contentType: string): string {
  const raw = contentType.split(';')[0] ?? contentType;
  return raw.trim().toLowerCase();
}

export function extForCoverMime(contentType: string): CoverExt {
  const mime = normalizeMime(contentType);
  const ext = COVER_MIME_TO_EXT[mime as CoverMime];
  if (!ext) throw AppError.of(400, 'INVALID_COVER');
  return ext;
}

export function validateCoverUpload(
  contentType: string,
  sizeBytes: number,
): { mime: CoverMime; ext: CoverExt } {
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0 || sizeBytes > COVER_MAX_BYTES) {
    throw AppError.of(400, 'INVALID_COVER');
  }
  const mime = normalizeMime(contentType) as CoverMime;
  const ext = COVER_MIME_TO_EXT[mime];
  if (!ext) throw AppError.of(400, 'INVALID_COVER');
  return { mime, ext };
}

export function coverKeyFor(
  userId: string,
  bookId: string,
  contentType: string,
  id: string = randomUUID(),
): string {
  const ext = extForCoverMime(contentType);
  return `covers/${userId}/${bookId}/${id}.${ext}`;
}

export function isCoverKeyForBook(key: string, userId: string, bookId: string): boolean {
  const prefix = `covers/${userId}/${bookId}/`;
  if (!key.startsWith(prefix)) return false;
  const rest = key.slice(prefix.length);
  if (rest.includes('/') || rest.includes('\\') || rest.includes('..')) return false;
  return COVER_KEY_FILE.test(rest);
}

export async function putObject(
  key: string,
  body: Uint8Array,
  contentType: string,
): Promise<void> {
  const { cfg, client } = getClient();
  await client.send(
    new PutObjectCommand({
      Bucket: cfg.bucket,
      Key: key,
      Body: body,
      ContentType: contentType,
    }),
  );
}

export async function presignPut(
  key: string,
  contentType: string,
  ttlSec = COVER_PUT_TTL_SEC,
): Promise<string> {
  const { cfg, client } = getClient();
  return getSignedUrl(
    client,
    new PutObjectCommand({
      Bucket: cfg.bucket,
      Key: key,
      ContentType: contentType,
    }),
    { expiresIn: ttlSec },
  );
}

export async function presignGet(key: string, ttlSec = COVER_GET_TTL_SEC): Promise<string> {
  const { cfg, client } = getClient();
  return getSignedUrl(
    client,
    new GetObjectCommand({
      Bucket: cfg.bucket,
      Key: key,
    }),
    { expiresIn: ttlSec },
  );
}

export async function deleteObject(key: string): Promise<void> {
  const { cfg, client } = getClient();
  await client.send(
    new DeleteObjectCommand({
      Bucket: cfg.bucket,
      Key: key,
    }),
  );
}

export async function signCoverUrl(coverKey: string | null): Promise<string | null> {
  if (!coverKey || !isStorageConfigured()) return null;
  try {
    return await presignGet(coverKey, COVER_GET_TTL_SEC);
  } catch {
    return null;
  }
}
