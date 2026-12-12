import { createSyncJobInputSchema, sourceSearchQuerySchema } from '@folio/dto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireUser } from '../auth/authenticate.js';
import { listAvailableSources, searchAcrossSources } from './sources.service.js';
import {
  cancelSyncJob,
  createSyncJob,
  getSyncJob,
  listSyncJobs,
} from './sync-jobs.service.js';

const syncJobIdParamsSchema = z.object({ id: z.string().uuid() });

export function registerSourceRoutes(app: FastifyInstance): void {
  const auth = { preHandler: [app.authenticate] };

  app.get('/api/sources', auth, async () => {
    return { items: listAvailableSources() };
  });

  app.get('/api/sources/search', auth, async (req) => {
    const query = sourceSearchQuerySchema.parse(req.query);
    return searchAcrossSources(query);
  });

  app.get('/api/sources/sync-jobs', auth, async (req) => {
    return listSyncJobs(requireUser(req).id);
  });

  app.post('/api/sources/sync-jobs', auth, async (req, reply) => {
    const input = createSyncJobInputSchema.parse(req.body ?? {});
    const job = await createSyncJob(requireUser(req).id, input);
    return reply.code(201).send(job);
  });

  app.get('/api/sources/sync-jobs/:id', auth, async (req) => {
    const { id } = syncJobIdParamsSchema.parse(req.params);
    return getSyncJob(requireUser(req).id, id);
  });

  app.post('/api/sources/sync-jobs/:id/cancel', auth, async (req) => {
    const { id } = syncJobIdParamsSchema.parse(req.params);
    return cancelSyncJob(requireUser(req).id, id);
  });
}
