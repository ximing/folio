import {
  changePasswordInputSchema,
  createAccessTokenInputSchema,
  updateProfileInputSchema,
} from '@folio/dto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  createAccessToken,
  deleteAccessToken,
  listAccessTokens,
} from '../auth/access-tokens.js';
import { requireUser } from '../auth/authenticate.js';
import { changePassword, updateProfile } from './users.service.js';

const idParamsSchema = z.object({ id: z.string().uuid() });

export function registerUserRoutes(app: FastifyInstance): void {
  const auth = { preHandler: [app.authenticate] };

  app.patch('/api/me', auth, async (req) => {
    const input = updateProfileInputSchema.parse(req.body ?? {});
    return updateProfile(requireUser(req).id, input);
  });

  app.post('/api/me/password', auth, async (req, reply) => {
    const input = changePasswordInputSchema.parse(req.body ?? {});
    return changePassword(requireUser(req).id, input, req, reply);
  });

  app.get('/api/tokens', auth, async (req) => {
    const items = await listAccessTokens(requireUser(req).id);
    return { items };
  });

  app.post('/api/tokens', auth, async (req, reply) => {
    const input = createAccessTokenInputSchema.parse(req.body ?? {});
    const created = await createAccessToken(requireUser(req).id, input);
    return reply.code(201).send(created);
  });

  app.delete('/api/tokens/:id', auth, async (req, reply) => {
    const { id } = idParamsSchema.parse(req.params);
    await deleteAccessToken(requireUser(req).id, id);
    return reply.code(204).send();
  });
}
