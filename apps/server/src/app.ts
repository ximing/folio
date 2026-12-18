import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import { registerAppReleaseRoutes } from './app-release/app-release.routes.js';
import { registerAuthRoutes } from './auth/auth.routes.js';
import { authenticate } from './auth/authenticate.js';
import { oidcReqSerializer } from './auth/oidc-logic.js';
import { registerOidcRoutes } from './auth/oidc.routes.js';
import { logOidcStartup } from './auth/oidc.service.js';
import { registerBookRoutes } from './books/books.routes.js';
import { registerCharacterRoutes } from './characters/characters.routes.js';
import { config } from './config.js';
import { getDb, setDb, type Database } from './db/index.js';
import { registerErrorHandler } from './plugins/error-handler.js';
import { registerSourceRoutes } from './sources/sources.routes.js';
import { registerReadingRoutes } from './reading/reading.routes.js';
import { registerTranslationRoutes } from './translation/translation.routes.js';
import './types.js';
import { registerUserRoutes } from './users/users.routes.js';
import { registerWebStatic } from './web-static.js';

export interface BuildAppOptions {
  db?: Database;
  registerExtraRoutes?: (app: FastifyInstance) => void | Promise<void>;
}

export async function buildApp(opts: BuildAppOptions = {}): Promise<FastifyInstance> {
  if (opts.db) setDb(opts.db);

  const app = Fastify({
    logger: {
      level: config.NODE_ENV === 'test' ? 'error' : config.LOG_LEVEL,
      serializers: { req: oidcReqSerializer },
    },
    requestIdHeader: 'x-request-id',
  } as FastifyServerOptions);

  app.decorate('db', getDb());
  app.decorate('authenticate', authenticate);

  await app.register(cors, {
    origin: config.WEB_ORIGIN,
    credentials: true,
  });
  await app.register(cookie, { secret: config.COOKIE_SECRET });
  await app.register(multipart, {
    limits: {
      fileSize: config.BOOK_MAX_FILE_BYTES,
      files: 4,
      fields: 50,
      parts: 60,
    },
    throwFileSizeLimit: true,
  });

  registerErrorHandler(app);

  app.get('/health', async () => ({ ok: true }));

  registerAuthRoutes(app);
  registerOidcRoutes(app);
  logOidcStartup(app.log);
  registerAppReleaseRoutes(app);
  registerUserRoutes(app);
  registerBookRoutes(app);
  registerReadingRoutes(app);
  registerCharacterRoutes(app);
  registerTranslationRoutes(app);

  registerSourceRoutes(app);
  if (opts.registerExtraRoutes) {
    await opts.registerExtraRoutes(app);
  }

  await registerWebStatic(app);

  return app;
}
