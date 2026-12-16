import { useLocalSearchParams } from 'expo-router';
import { useAuth } from '../../src/services/auth.service.js';
import { RequireAuth } from '../../src/components/RequireAuth.js';
import { ReaderScreen } from '../../src/features/reader/ReaderScreen.js';

function pickSingleParam(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export default function ReaderRoute() {
  const { id, chapter, q } = useLocalSearchParams<{
    id: string;
    chapter?: string | string[];
    q?: string | string[];
  }>();
  const { serverUrl, user } = useAuth();
  const bookId = pickSingleParam(id);
  if (!bookId) return null;

  const rawChapter = pickSingleParam(chapter);
  const parsedChapter = rawChapter !== undefined ? Number.parseInt(rawChapter, 10) : NaN;
  const initialChapterIndex =
    Number.isFinite(parsedChapter) && parsedChapter >= 0 ? parsedChapter : undefined;
  const rawQuery = pickSingleParam(q)?.trim();
  const initialQuery = rawQuery ? rawQuery : undefined;

  return (
    <RequireAuth>
      <ReaderScreen
        key={JSON.stringify([serverUrl, user?.id, bookId])}
        bookId={bookId}
        initialChapterIndex={initialChapterIndex}
        initialQuery={initialQuery}
      />
    </RequireAuth>
  );
}
