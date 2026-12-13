import { useLocalSearchParams } from 'expo-router';
import { RequireAuth } from '../../src/components/RequireAuth';
import { BookDetailScreen } from '../../src/features/detail/BookDetailScreen';

export default function BookDetailRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const bookId = Array.isArray(id) ? id[0] : id;
  if (!bookId) return null;
  return (
    <RequireAuth>
      <BookDetailScreen bookId={bookId} />
    </RequireAuth>
  );
}
