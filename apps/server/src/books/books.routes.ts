import {
  bookCategorySchema,
  bookListQuerySchema,
  confirmCoverInputSchema,
  coverPresignInputSchema,
  inBookSearchQuerySchema,
  tagsArraySchema,
  updateBookInputSchema,
  updateReadingProgressInputSchema,
  type BookCategory,
} from '@folio/dto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireUser } from '../auth/authenticate.js';
import { AppError } from '../errors.js';
import { COVER_MAX_BYTES } from '../storage/s3.js';
import {
  confirmBookCover,
  deduplicateUserBooks,
  deleteBook,
  deleteBookCover,
  getBookChapter,
  getBookDetail,
  getBookDownload,
  listBookChapters,
  listBookMissingChapters,
  listBooks,
  listUserCategories,
  listUserTags,
  presignBookCover,
  searchBookContent,
  updateBook,
  uploadBookCoverDirect,
  uploadBookFromBuffer,
  upsertReadingProgress,
  type OnDuplicatePolicy,
} from './books.service.js';

const bookIdParamsSchema = z.object({ id: z.string().uuid() });
const chapterParamsSchema = z.object({
  id: z.string().uuid(),
  index: z.coerce.number().int().min(0),
});
const onDuplicateSchema = z.enum(['error', 'replace', 'keep']).default('error');

function parseMultipartTags(rawValues: string[]): string[] | undefined {
  if (rawValues.length === 0) return undefined;
  const collected: string[] = [];
  for (const raw of rawValues) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith('[')) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          for (const item of parsed) {
            if (typeof item === 'string' && item.trim()) {
              collected.push(item.trim());
            }
          }
          continue;
        }
      } catch {
        // fall through to comma-split
      }
    }
    for (const piece of trimmed.split(',')) {
      const cleaned = piece.trim();
      if (cleaned) collected.push(cleaned);
    }
  }
  return tagsArraySchema.parse(collected);
}

function encodeContentDisposition(filename: string): string {
  const asciiFallback = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_') || 'book.txt';
  const utf8Encoded = encodeURIComponent(filename).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${utf8Encoded}`;
}

export function registerBookRoutes(app: FastifyInstance): void {
  const auth = { preHandler: [app.authenticate] };

  app.post('/api/books/upload', auth, async (req, reply) => {
    if (!req.isMultipart()) {
      throw AppError.of(400, 'BOOK_FILE_INVALID');
    }

    let fileBuffer: Buffer | undefined;
    let originalFilename: string | null = null;
    let cover: { buffer: Buffer; contentType: string } | null = null;
    let title: string | undefined;
    let author: string | undefined;
    let description: string | null | undefined;
    let categoryRaw: string | undefined;
    let onDuplicateRaw: string | undefined;
    const rawTags: string[] = [];

    for await (const part of req.parts()) {
      if (part.type === 'file') {
        const buf = await part.toBuffer();
        if (part.fieldname === 'file') {
          fileBuffer = buf;
          originalFilename = part.filename || null;
        } else if (part.fieldname === 'cover') {
          if (buf.length > COVER_MAX_BYTES) {
            throw AppError.of(400, 'INVALID_COVER');
          }
          if (buf.length > 0) {
            cover = { buffer: buf, contentType: part.mimetype };
          }
        }
      } else {
        const val = typeof part.value === 'string' ? part.value : String(part.value ?? '');
        switch (part.fieldname) {
          case 'title':
            if (val.trim().length > 0) title = val.trim();
            break;
          case 'author':
            author = val.trim();
            break;
          case 'description':
            description = val.trim() || null;
            break;
          case 'tags':
            rawTags.push(val);
            break;
          case 'category':
            if (val.trim().length > 0) categoryRaw = val.trim();
            break;
          case 'onDuplicate':
            if (val.trim().length > 0) onDuplicateRaw = val.trim();
            break;
          default:
            break;
        }
      }
    }

    if (!fileBuffer) {
      throw AppError.of(400, 'BOOK_FILE_INVALID');
    }

    const onDuplicate: OnDuplicatePolicy = onDuplicateSchema.parse(onDuplicateRaw);
    const tags = parseMultipartTags(rawTags);
    const category: BookCategory | undefined = categoryRaw
      ? bookCategorySchema.parse(categoryRaw)
      : undefined;

    const book = await uploadBookFromBuffer({
      userId: requireUser(req).id,
      fileBuffer,
      originalFilename,
      title,
      author,
      description,
      tags,
      category,
      onDuplicate,
      cover,
    });

    return reply.code(201).send(book);
  });

  app.get('/api/books', auth, async (req) => {
    const query = bookListQuerySchema.parse(req.query);
    return listBooks(requireUser(req).id, query);
  });

  app.get('/api/books/tags', auth, async (req) => {
    const tags = await listUserTags(requireUser(req).id);
    return { tags };
  });

  app.get('/api/books/categories', auth, async (req) => {
    const items = await listUserCategories(requireUser(req).id);
    return { items };
  });

  app.post('/api/books/dedup', auth, async (req) => {
    return deduplicateUserBooks(requireUser(req).id);
  });

  app.get('/api/books/:id', auth, async (req) => {
    const { id } = bookIdParamsSchema.parse(req.params);
    return getBookDetail(requireUser(req).id, id);
  });

  app.get('/api/books/:id/missing-chapters', auth, async (req) => {
    const { id } = bookIdParamsSchema.parse(req.params);
    return listBookMissingChapters(requireUser(req).id, id);
  });

  app.patch('/api/books/:id', auth, async (req) => {
    const { id } = bookIdParamsSchema.parse(req.params);
    const input = updateBookInputSchema.parse(req.body ?? {});
    return updateBook(requireUser(req).id, id, input);
  });

  app.delete('/api/books/:id', auth, async (req, reply) => {
    const { id } = bookIdParamsSchema.parse(req.params);
    await deleteBook(requireUser(req).id, id);
    return reply.code(204).send();
  });

  app.post('/api/books/:id/cover/presign', auth, async (req) => {
    const { id } = bookIdParamsSchema.parse(req.params);
    const input = coverPresignInputSchema.parse(req.body);
    return presignBookCover(requireUser(req).id, id, input);
  });

  app.post('/api/books/:id/cover/confirm', auth, async (req) => {
    const { id } = bookIdParamsSchema.parse(req.params);
    const input = confirmCoverInputSchema.parse(req.body);
    return confirmBookCover(requireUser(req).id, id, input);
  });

  app.post('/api/books/:id/cover', auth, async (req) => {
    const { id } = bookIdParamsSchema.parse(req.params);
    if (!req.isMultipart()) {
      throw AppError.of(400, 'INVALID_COVER');
    }
    let coverBuffer: Buffer | undefined;
    let coverMime = '';
    for await (const part of req.parts()) {
      if (part.type === 'file') {
        const buf = await part.toBuffer();
        if (!coverBuffer && (part.fieldname === 'cover' || part.fieldname === 'file')) {
          coverBuffer = buf;
          coverMime = part.mimetype;
        }
      }
    }
    if (!coverBuffer || coverBuffer.length === 0) {
      throw AppError.of(400, 'INVALID_COVER');
    }
    return uploadBookCoverDirect(requireUser(req).id, id, coverBuffer, coverMime);
  });

  app.delete('/api/books/:id/cover', auth, async (req) => {
    const { id } = bookIdParamsSchema.parse(req.params);
    return deleteBookCover(requireUser(req).id, id);
  });

  app.get('/api/books/:id/download', auth, async (req, reply) => {
    const { id } = bookIdParamsSchema.parse(req.params);
    const validator = req.headers['if-range'];
    const { stream, filename, fileSizeBytes, etag, range } = await getBookDownload(
      requireUser(req).id,
      id,
      req.headers.range,
      Array.isArray(validator) ? '' : validator,
    );
    reply.header('Accept-Ranges', 'bytes').header('ETag', etag);
    if (range.status === 416) {
      return reply.code(416).header('Content-Range', 'bytes */' + fileSizeBytes).send();
    }
    if (range.status === 206) {
      reply.code(206).header('Content-Range', 'bytes ' + range.start + '-' + range.end + '/' + fileSizeBytes);
    }
    const length = range.status === 206 ? range.end - range.start + 1 : fileSizeBytes;
    return reply
      .header('Content-Type', 'text/plain; charset=utf-8')
      .header('Content-Disposition', encodeContentDisposition(filename))
      .header('Content-Length', String(length))
      .send(stream);
  });

  app.get('/api/books/:id/chapters', auth, async (req) => {
    const { id } = bookIdParamsSchema.parse(req.params);
    return listBookChapters(requireUser(req).id, id);
  });

  app.get('/api/books/:id/chapters/:index', auth, async (req) => {
    const { id, index } = chapterParamsSchema.parse(req.params);
    return getBookChapter(requireUser(req).id, id, index);
  });

  app.get('/api/books/:id/search', auth, async (req) => {
    const { id } = bookIdParamsSchema.parse(req.params);
    const { q, limit } = inBookSearchQuerySchema.parse(req.query);
    return searchBookContent(requireUser(req).id, id, q, limit);
  });

  app.put('/api/books/:id/progress', auth, async (req) => {
    const { id } = bookIdParamsSchema.parse(req.params);
    const input = updateReadingProgressInputSchema.parse(req.body ?? {});
    return upsertReadingProgress(requireUser(req).id, id, input);
  });
}
