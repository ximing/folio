import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fastifyStatic from '@fastify/static';
import type { FastifyInstance } from 'fastify';
import { config } from './config.js';

export function resolveWebDistRoot(): string | null {
  if (config.NODE_ENV === 'test') return null;
  // Works in both dev (apps/server/src -> ../../web/dist) and Docker prod (apps/server/dist -> ../../web/dist).
  const here = path.dirname(fileURLToPath(import.meta.url));
  const dist = path.resolve(here, '../../web/dist');
  return existsSync(path.join(dist, 'index.html')) ? dist : null;
}

export async function registerWebStatic(app: FastifyInstance): Promise<void> {
  const dist = resolveWebDistRoot();
  if (!dist) return;

  app.webDistRoot = dist;

  await app.register(fastifyStatic, {
    root: dist,
    prefix: '/',
    setHeaders: (res, pathname) => {
      if (pathname.includes('/assets/')) {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      }
    },
  });
}
