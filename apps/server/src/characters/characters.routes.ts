import {
  addCharacterExcerptSchema,
  characterViewQuerySchema,
  createCharacterCardSchema,
  createCharacterLinkSchema,
  updateCharacterCardSchema,
} from '@folio/dto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireUser } from '../auth/authenticate.js';
import {
  addCharacterExcerpt,
  createCharacterCard,
  createCharacterLink,
  deleteCharacterCard,
  deleteCharacterExcerpt,
  deleteCharacterLink,
  getCharacterGraph,
  updateCharacterCard,
} from './characters.service.js';

const bookParams = z.object({ id: z.string().uuid() });
const cardParams = z.object({ id: z.string().uuid(), cardId: z.string().uuid() });
const excerptParams = cardParams.extend({ excerptId: z.string().uuid() });
const linkParams = z.object({ id: z.string().uuid(), linkId: z.string().uuid() });

export function registerCharacterRoutes(app: FastifyInstance): void {
  const auth = { preHandler: [app.authenticate] };

  app.get('/api/books/:id/characters', auth, async (req) => {
    const { id } = bookParams.parse(req.params);
    const query = characterViewQuerySchema.parse(req.query ?? {});
    return getCharacterGraph(requireUser(req).id, id, query);
  });

  app.post('/api/books/:id/characters', auth, async (req) => {
    const { id } = bookParams.parse(req.params);
    const query = characterViewQuerySchema.parse(req.query ?? {});
    const input = createCharacterCardSchema.parse(req.body ?? {});
    return createCharacterCard(requireUser(req).id, id, input, query);
  });

  app.post('/api/books/:id/characters/relations', auth, async (req) => {
    const { id } = bookParams.parse(req.params);
    const query = characterViewQuerySchema.parse(req.query ?? {});
    const input = createCharacterLinkSchema.parse(req.body ?? {});
    return createCharacterLink(requireUser(req).id, id, input, query);
  });

  app.delete('/api/books/:id/characters/relations/:linkId', auth, async (req) => {
    const { id, linkId } = linkParams.parse(req.params);
    const query = characterViewQuerySchema.parse(req.query ?? {});
    return deleteCharacterLink(requireUser(req).id, id, linkId, query);
  });

  app.patch('/api/books/:id/characters/:cardId', auth, async (req) => {
    const { id, cardId } = cardParams.parse(req.params);
    const query = characterViewQuerySchema.parse(req.query ?? {});
    const input = updateCharacterCardSchema.parse(req.body ?? {});
    return updateCharacterCard(requireUser(req).id, id, cardId, input, query);
  });

  app.delete('/api/books/:id/characters/:cardId', auth, async (req) => {
    const { id, cardId } = cardParams.parse(req.params);
    const query = characterViewQuerySchema.parse(req.query ?? {});
    return deleteCharacterCard(requireUser(req).id, id, cardId, query);
  });

  app.post('/api/books/:id/characters/:cardId/excerpts', auth, async (req) => {
    const { id, cardId } = cardParams.parse(req.params);
    const query = characterViewQuerySchema.parse(req.query ?? {});
    const input = addCharacterExcerptSchema.parse(req.body ?? {});
    return addCharacterExcerpt(requireUser(req).id, id, cardId, input, query);
  });

  app.delete('/api/books/:id/characters/:cardId/excerpts/:excerptId', auth, async (req) => {
    const { id, cardId, excerptId } = excerptParams.parse(req.params);
    const query = characterViewQuerySchema.parse(req.query ?? {});
    return deleteCharacterExcerpt(requireUser(req).id, id, cardId, excerptId, query);
  });
}
