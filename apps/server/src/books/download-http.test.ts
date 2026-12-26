import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify, { type FastifyRequest } from 'fastify';
import { expect, it, vi } from 'vitest';
import { registerBookRoutes } from './books.routes.js';
import { bookRelPathFor, writeBookFileAtomic } from '../storage/local-books.js';

// Run from the workspace root to exercise the route without the server's
// PostgreSQL global setup. Only authentication, the row lookup and config
// are simulated. The service, file handle, byte stream and HTTP reply are real.
const { config, lookup } = vi.hoisted(() => ({ config: { DATA_DIR: '' }, lookup: vi.fn() }));
vi.mock('../config.js', () => ({ config }));
vi.mock('../auth/authenticate.js', () => ({ requireUser: (req: FastifyRequest) => req.user }));
vi.mock('../db/index.js', () => ({
  getDb: () => ({
    select() { return this; },
    from() { return this; },
    where() { return this; },
    limit: lookup,
  }),
}));

it('streams inclusive byte ranges, validates the current snapshot and preserves full downloads', async () => {
  const userId = randomUUID();
  const id = randomUUID();
  const url = '/api/books/' + id + '/download';
  const bytes = Buffer.from('序🌙\n第一章\nThe river\n第二章\n夜色。');
  const digest = createHash('sha256').update(bytes).digest('hex');
  const etag = '"' + digest + '"';
  const fileRelPath = bookRelPathFor(userId, id);
  lookup.mockResolvedValue([{
    id, userId, fileRelPath, title: '沿江的信', storageDriver: 'local',
    fileSizeBytes: bytes.length, contentSha256: digest,
  }]);
  const app = Fastify();
  app.decorate('authenticate', async (req, reply) => {
    if (!req.headers.authorization) {
      await reply.code(401).send();
      return;
    }
    req.user = { id: userId };
  });
  registerBookRoutes(app);
  const get = (extra: Record<string, string> = {}) =>
    app.inject({ method: 'GET', url, headers: { authorization: 'Bearer fixture', ...extra } });

  config.DATA_DIR = await mkdtemp(join(tmpdir(), 'folio-download-'));
  try {
    await writeBookFileAtomic(fileRelPath, bytes);
    const denied = await app.inject({ method: 'GET', url, headers: { range: 'bytes=0-1' } });
    expect(denied.statusCode).toBe(401);
    expect(lookup).not.toHaveBeenCalled();
    const full = await get();
    expect(full.statusCode).toBe(200);
    expect(full.headers['content-type']).toBe('text/plain; charset=utf-8');
    expect(full.headers['content-length']).toBe(String(bytes.length));
    expect(full.headers['content-disposition']).toContain(encodeURIComponent('沿江的信.txt'));
    expect(full.headers['accept-ranges']).toBe('bytes');
    expect(full.headers.etag).toBe(etag);
    expect(full.headers['content-range']).toBeUndefined();
    expect(full.rawPayload).toEqual(bytes);

    // Cut inside the emoji. Reassembling decoded strings would corrupt it.
    const first = await get({ range: 'bytes=0-4' });
    const tail = await get({ range: 'bytes=5-', 'if-range': etag });
    expect(first.statusCode).toBe(206);
    expect(first.headers['content-length']).toBe('5');
    expect(first.rawPayload).toEqual(bytes.subarray(0, 5));
    expect(tail.statusCode).toBe(206);
    expect(tail.headers.etag).toBe(etag);
    expect(tail.headers['content-disposition']).toBe(full.headers['content-disposition']);
    expect(tail.headers['content-range']).toBe('bytes 5-' + (bytes.length - 1) + '/' + bytes.length);
    expect(tail.headers['content-length']).toBe(String(bytes.length - 5));
    expect(Buffer.concat([first.rawPayload, tail.rawPayload])).toEqual(bytes);
    expect((await get({ range: 'bytes=-4' })).rawPayload).toEqual(bytes.subarray(-4));
    for (const validator of ['"old"', 'W/' + etag, etag + ', ' + etag]) {
      const stale = await get({ range: 'bytes=5-', 'if-range': validator });
      expect(stale.statusCode).toBe(200);
      expect(stale.headers['content-range']).toBeUndefined();
      expect(stale.rawPayload).toEqual(bytes);
    }

    // Prove an unsatisfiable request does not open a file or trigger storage I/O.
    await rm(join(config.DATA_DIR, fileRelPath));
    const invalid = await get({ range: 'bytes=' + bytes.length + '-' });
    expect(invalid.statusCode).toBe(416);
    expect(invalid.headers['content-range']).toBe('bytes */' + bytes.length);
    expect(invalid.rawPayload.length).toBe(0);
  } finally {
    await app.close();
    await rm(config.DATA_DIR, { recursive: true, force: true });
  }
});
