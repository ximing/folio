import { describe, expect, it } from 'vitest';
import {
  COVER_MAX_BYTES,
  coverKeyFor,
  isCoverKeyForBook,
  validateCoverUpload,
} from './s3.js';

describe('S3 cover key & validation', () => {
  const userId = '11111111-1111-4111-8111-111111111111';
  const otherUserId = '22222222-2222-4222-8222-222222222222';
  const bookId = '33333333-3333-4333-8333-333333333333';
  const otherBookId = '44444444-4444-4444-8444-444444444444';

  it('generates and validates strict cover keys scoped to userId and bookId', () => {
    const key = coverKeyFor(userId, bookId, 'image/webp');
    expect(key).toMatch(
      new RegExp(`^covers/${userId}/${bookId}/[0-9a-f-]{36}\\.webp$`, 'i'),
    );
    expect(isCoverKeyForBook(key, userId, bookId)).toBe(true);
    expect(isCoverKeyForBook(key, otherUserId, bookId)).toBe(false);
    expect(isCoverKeyForBook(key, userId, otherBookId)).toBe(false);
    expect(isCoverKeyForBook(`covers/${userId}/${bookId}/../evil.png`, userId, bookId)).toBe(
      false,
    );
    expect(
      isCoverKeyForBook(
        `covers/${userId}/${bookId}/11111111-1111-4111-8111-111111111111.svg`,
        userId,
        bookId,
      ),
    ).toBe(false);
    expect(
      isCoverKeyForBook(
        `covers/${userId}/${bookId}/nested/11111111-1111-4111-8111-111111111111.jpg`,
        userId,
        bookId,
      ),
    ).toBe(false);
  });

  it('validates cover mime types and size limits', () => {
    expect(validateCoverUpload('image/jpeg', 1024)).toEqual({
      mime: 'image/jpeg',
      ext: 'jpg',
    });
    expect(validateCoverUpload('image/png; charset=binary', COVER_MAX_BYTES)).toEqual({
      mime: 'image/png',
      ext: 'png',
    });
    expect(() => validateCoverUpload('image/gif', 1024)).toThrow();
    expect(() => validateCoverUpload('image/jpeg', 0)).toThrow();
    expect(() => validateCoverUpload('image/jpeg', COVER_MAX_BYTES + 1)).toThrow();
  });
});
