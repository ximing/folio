import {
  catalogEntryListQuerySchema,
  createSyncBatchInputSchema,
  createSyncJobInputSchema,
  retrySyncJobInputSchema,
  sourceSearchQuerySchema,
  startCatalogCrawlInputSchema,
  syncJobListQuerySchema,
  updateCatalogCrawlInputSchema,
} from '@folio/dto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireUser } from '../auth/authenticate.js';
import {
  getCatalogSummary,
  listCatalogEntries,
  listCatalogFeeds,
  pauseAllCatalogCrawls,
  startCatalogCrawls,
  updateCatalogCrawl,
} from './catalog.service.js';
import { listAvailableSources, searchAcrossSources } from './sources.service.js';
import {
  cancelSyncJob,
  createSyncBatch,
  createSyncJob,
  getSyncBatch,
  getSyncJob,
  listSyncBatches,
  listSyncJobFailures,
  listSyncJobs,
  retrySyncJob,
} from './sync-jobs.service.js';

const uuidIdParamsSchema = z.object({ id: z.string().uuid() });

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
    const query = syncJobListQuerySchema.parse(req.query ?? {});
    return listSyncJobs(requireUser(req).id, query);
  });

  app.post('/api/sources/sync-jobs', auth, async (req, reply) => {
    const input = createSyncJobInputSchema.parse(req.body ?? {});
    const job = await createSyncJob(requireUser(req).id, input);
    return reply.code(201).send(job);
  });

  app.get('/api/sources/sync-jobs/:id', auth, async (req) => {
    const { id } = uuidIdParamsSchema.parse(req.params);
    return getSyncJob(requireUser(req).id, id);
  });

  app.post('/api/sources/sync-jobs/:id/cancel', auth, async (req) => {
    const { id } = uuidIdParamsSchema.parse(req.params);
    return cancelSyncJob(requireUser(req).id, id);
  });

  app.post('/api/sources/sync-jobs/:id/retry', auth, async (req) => {
    const { id } = uuidIdParamsSchema.parse(req.params);
    const input = retrySyncJobInputSchema.parse(req.body ?? {});
    return retrySyncJob(requireUser(req).id, id, input);
  });

  app.get('/api/sources/sync-jobs/:id/failures', auth, async (req) => {
    const { id } = uuidIdParamsSchema.parse(req.params);
    return listSyncJobFailures(requireUser(req).id, id);
  });

  app.post('/api/sources/sync-batches', auth, async (req, reply) => {
    const input = createSyncBatchInputSchema.parse(req.body ?? {});
    const batch = await createSyncBatch(requireUser(req).id, input);
    return reply.code(201).send(batch);
  });

  app.get('/api/sources/sync-batches', auth, async (req) => {
    return listSyncBatches(requireUser(req).id);
  });

  app.get('/api/sources/sync-batches/:id', auth, async (req) => {
    const { id } = uuidIdParamsSchema.parse(req.params);
    return getSyncBatch(requireUser(req).id, id);
  });

  app.get('/api/sources/catalog/feeds', auth, async () => {
    return { items: listCatalogFeeds() };
  });

  app.get('/api/sources/catalog/summary', auth, async (req) => {
    return getCatalogSummary(requireUser(req).id);
  });

  app.post('/api/sources/catalog/crawls', auth, async (req) => {
    const input = startCatalogCrawlInputSchema.parse(req.body ?? {});
    return startCatalogCrawls(requireUser(req).id, input);
  });

  app.post('/api/sources/catalog/crawls/pause-all', auth, async (req) => {
    return pauseAllCatalogCrawls(requireUser(req).id);
  });

  app.patch('/api/sources/catalog/crawls/:id', auth, async (req) => {
    const { id } = uuidIdParamsSchema.parse(req.params);
    const input = updateCatalogCrawlInputSchema.parse(req.body ?? {});
    return updateCatalogCrawl(requireUser(req).id, id, input);
  });

  app.get('/api/sources/catalog/entries', auth, async (req) => {
    const query = catalogEntryListQuerySchema.parse(req.query ?? {});
    return listCatalogEntries(requireUser(req).id, query);
  });
}
