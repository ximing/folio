import { characterViewQuerySchema, extractCharactersInputSchema } from '@folio/dto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireUser } from '../auth/authenticate.js';
import { extractCharacters, getCharacterGraph } from './characters.service.js';

const paramsSchema = z.object({ id: z.string().uuid() });

export function registerCharacterRoutes(app: FastifyInstance): void {
  const auth = { preHandler: [app.authenticate] };

  app.get('/api/books/:id/characters', auth, async (req) => {
    const { id } = paramsSchema.parse(req.params);
    const query = characterViewQuerySchema.parse(req.query ?? {});
    return getCharacterGraph(requireUser(req).id, id, query);
  });

  app.post('/api/books/:id/characters/extract', auth, async (req) => {
    const { id } = paramsSchema.parse(req.params);
    const input = extractCharactersInputSchema.parse(req.body ?? {});
    return extractCharacters(requireUser(req).id, id, input);
  });
}
