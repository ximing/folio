import { oidcMobileExchangeInputSchema } from '@folio/dto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../config.js';
import { assertLoginRateLimit } from './auth-rate-limit.js';
import { requireUser } from './authenticate.js';
import {
  beginOidc,
  clearOidcCookie,
  completeOidc,
  exchangeMobileOidcCode,
  oidcAccount,
  oidcFailureLocation,
  oidcStatus,
  readOidcCookieClient,
  type OidcClient,
} from './oidc.service.js';

const oidcReturnQuerySchema = z.object({
  return: z.string().max(512).optional(),
});

function returnQuery(query: unknown): string | undefined {
  const parsed = oidcReturnQuerySchema.safeParse(query);
  return parsed.success ? parsed.data.return : undefined;
}

function clientQuery(query: unknown): OidcClient {
  if (query && typeof query === 'object' && 'client' in query) {
    return (query as { client?: unknown }).client === 'mobile' ? 'mobile' : 'web';
  }
  return 'web';
}

export function registerOidcRoutes(app: FastifyInstance): void {
  app.get('/api/auth/oidc/status', async () => oidcStatus());

  app.get('/api/auth/oidc/start', async (req, reply) => {
    const client = clientQuery(req.query);
    try {
      return reply.redirect(await beginOidc(req, reply, 'login', returnQuery(req.query), client));
    } catch {
      clearOidcCookie(reply);
      return reply.redirect(oidcFailureLocation('login', 'OIDC_UNAVAILABLE', client));
    }
  });

  app.get('/api/auth/oidc/callback', async (req, reply) => {
    try {
      return reply.redirect(await completeOidc(req, reply));
    } catch {
      clearOidcCookie(reply);
      const client = readOidcCookieClient(req);
      return reply.redirect(oidcFailureLocation('login', 'OIDC_UNAVAILABLE', client));
    }
  });

  app.post('/api/auth/oidc/mobile-exchange', async (req, reply) => {
    if (config.NODE_ENV !== 'test') assertLoginRateLimit(req.ip);
    const input = oidcMobileExchangeInputSchema.parse(req.body);
    return exchangeMobileOidcCode(input.code, reply);
  });

  app.get('/api/auth/oidc/bind/start', async (req, reply) => {
    try {
      return reply.redirect(await beginOidc(req, reply, 'bind', returnQuery(req.query)));
    } catch {
      clearOidcCookie(reply);
      return reply.redirect(oidcFailureLocation('bind', 'OIDC_UNAVAILABLE'));
    }
  });

  app.get('/api/me/oidc', { preHandler: [app.authenticate] }, async (req) => {
    return oidcAccount(requireUser(req).id);
  });
}
