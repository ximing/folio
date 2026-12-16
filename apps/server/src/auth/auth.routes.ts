import { loginInputSchema, registerInputSchema } from '@folio/dto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { config } from '../config.js';
import { authModeFromOrigin } from './auth-logic.js';
import {
  assertLoginRateLimit,
  assertRefreshRateLimit,
  assertRegisterRateLimit,
} from './auth-rate-limit.js';
import {
  assertRegistrationEnabled,
  getMe,
  loginUser,
  logoutSession,
  refreshSession,
  registerUser,
} from './auth.service.js';
import { requireUser } from './authenticate.js';
import { clearAuthCookies } from './cookies.js';

const refreshBodySchema = z
  .object({
    refreshToken: z.string().min(1).optional(),
  })
  .optional();

function modeOf(req: FastifyRequest) {
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
  return authModeFromOrigin(origin, config.WEB_ORIGIN);
}

export function registerAuthRoutes(app: FastifyInstance): void {
  app.post('/api/auth/register', async (req, reply) => {
    assertRegistrationEnabled();
    if (config.NODE_ENV !== 'test') assertRegisterRateLimit(req.ip);
    const input = registerInputSchema.parse(req.body);
    const response = await registerUser(input, reply, modeOf(req));
    return reply.code(201).send(response);
  });

  app.post('/api/auth/login', async (req, reply) => {
    const input = loginInputSchema.parse(req.body);
    if (config.NODE_ENV !== 'test') assertLoginRateLimit(req.ip, input.email);
    return loginUser(input, reply, modeOf(req));
  });

  app.post('/api/auth/refresh', async (req, reply) => {
    if (config.NODE_ENV !== 'test') assertRefreshRateLimit(req.ip);
    const parsed = refreshBodySchema.parse(req.body);
    return refreshSession(req, reply, parsed?.refreshToken, modeOf(req));
  });

  app.post('/api/auth/logout', async (req, reply) => {
    await logoutSession(req);
    clearAuthCookies(reply);
    return reply.code(204).send();
  });

  app.get('/api/auth/me', { preHandler: [app.authenticate] }, async (req) => {
    return getMe(requireUser(req).id);
  });
}
