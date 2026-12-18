import {
  isDateString,
  readingCalendarQuerySchema,
  readingSessionBatchSchema,
  timeZoneSchema,
} from '@folio/dto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireUser } from '../auth/authenticate.js';
import {
  getReadingCalendar,
  getReadingDay,
  getReadingSummary,
  getReadingYear,
  recordReadingSessions,
} from './reading.service.js';

const zoneQuery = z.object({ timeZone: timeZoneSchema });
const yearParams = z.object({ year: z.coerce.number().int().min(2000).max(2100) });
const dateParams = z.object({ date: z.string().refine(isDateString, '日期无效') });

export function registerReadingRoutes(app: FastifyInstance): void {
  const auth = { preHandler: [app.authenticate] };

  app.post('/api/reading/sessions', auth, async (req) => {
    const body = readingSessionBatchSchema.parse(req.body ?? {});
    return recordReadingSessions(requireUser(req).id, body.sessions);
  });

  app.get('/api/reading/summary', auth, async (req) => {
    const query = zoneQuery.parse(req.query);
    return getReadingSummary(requireUser(req).id, query.timeZone);
  });

  app.get('/api/reading/calendar', auth, async (req) => {
    const query = readingCalendarQuerySchema.parse(req.query);
    return getReadingCalendar(requireUser(req).id, query.year, query.month, query.timeZone);
  });

  app.get('/api/reading/days/:date', auth, async (req) => {
    const { date } = dateParams.parse(req.params);
    const query = zoneQuery.parse(req.query);
    return getReadingDay(requireUser(req).id, date, query.timeZone);
  });

  app.get('/api/reading/years/:year', auth, async (req) => {
    const { year } = yearParams.parse(req.params);
    const query = zoneQuery.parse(req.query);
    return getReadingYear(requireUser(req).id, year, query.timeZone);
  });
}
