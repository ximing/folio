import { useEffect, useState } from 'react';
import { useLocalSearchParams } from 'expo-router';
import type { TextPosition } from '@folio/dto';
import { RequireAuth } from '../../src/components/RequireAuth';
import { progressForCharacterRequest } from '../../src/features/characters/boundary';
import { CharacterGraphScreen } from '../../src/features/characters/CharacterGraphScreen';
import { readCharacterCeiling } from '../../src/features/characters/runtime';
import { useAuth } from '../../src/services/auth.service';

function one(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function nonNegative(value: string | undefined): number | null {
  if (value === undefined || value.trim() === '') return null;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) return null;
  return parsed;
}

export default function CharacterRoute() {
  const params = useLocalSearchParams<{
    bookId: string;
    chapter?: string | string[];
    paragraph?: string | string[];
    title?: string | string[];
  }>();
  const bookId = one(params.bookId);
  if (!bookId) return null;
  const chapterIndex = nonNegative(one(params.chapter)) ?? 0;
  const paragraphIndex = nonNegative(one(params.paragraph)) ?? 0;
  const title = one(params.title);
  const requested = { chapterIndex, paragraphIndex };
  return (
    <RequireAuth>
      <CharacterProgress
        bookId={bookId}
        requested={requested}
        fallbackTitle={title}
      />
    </RequireAuth>
  );
}

function CharacterProgress({
  bookId,
  requested,
  fallbackTitle,
}: {
  bookId: string;
  requested: TextPosition;
  fallbackTitle?: string;
}) {
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const [progress, setProgress] = useState<TextPosition>(requested);

  useEffect(() => {
    if (!userId) return;
    let active = true;
    setProgress(requested);
    void readCharacterCeiling(userId, bookId).then((saved) => {
      if (!active) return;
      setProgress(progressForCharacterRequest(requested, saved));
    });
    return () => {
      active = false;
    };
  }, [bookId, requested.chapterIndex, requested.paragraphIndex, userId]);

  return (
    <CharacterGraphScreen
      bookId={bookId}
      requested={requested}
      progress={progress}
      fallbackTitle={fallbackTitle}
    />
  );
}
