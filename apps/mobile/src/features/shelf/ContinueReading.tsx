import type { Book } from '@folio/dto';
import { router } from 'expo-router';
import { ArrowRight } from 'lucide-react-native';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { BookCover } from '../../components/BookCover.js';
import { RiverWash } from '../../components/Bookplate.js';
import { computeReadingPercent } from '../../lib/format.js';
import { useTheme } from '../../theme/use-theme.js';

export function ContinueReading({ book }: { book: Book }) {
  const t = useTheme();
  const progress = book.readingProgress;
  if (!progress) return null;
  const percent = computeReadingPercent(progress.chapterIndex, progress.scrollRatio, book.chapterCount);
  return (
    <Pressable
      onPress={() => router.push(`/reader/${book.id}`)}
      accessibilityRole="button"
      accessibilityLabel={`继续阅读《${book.title}》，第 ${progress.chapterIndex + 1} 章，已读 ${percent}%`}
      style={({ pressed }) => [styles.panel, { backgroundColor: t.accentSoft, opacity: pressed ? 0.78 : 1 }]}
    >
      <RiverWash />
      <BookCover title={book.title} author={book.author} coverUrl={book.coverUrl} size="md" />
      <View style={styles.text}>
        <Text numberOfLines={1} style={[styles.title, { color: t.fgPrimary }]}>{book.title}</Text>
        <Text style={[t.type.meta, { color: t.fgPrimary }]}>第 {progress.chapterIndex + 1} 章 · 已读 {percent}%</Text>
        <View style={[styles.action, { backgroundColor: t.accent }]}>
          <Text style={[t.type.meta, { color: t.fgOnAccent, fontWeight: '600' }]}>继续阅读</Text>
          <ArrowRight size={15} color={t.fgOnAccent} />
        </View>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  panel: {
    flexDirection: 'row', alignItems: 'center', gap: 16, padding: 16,
    borderRadius: 16, overflow: 'hidden', marginBottom: 8,
  },
  text: { flex: 1, gap: 5 },
  title: { fontFamily: 'serif', fontWeight: '700', fontSize: 20, lineHeight: 28 },
  action: {
    marginTop: 5, paddingHorizontal: 12, paddingVertical: 7, borderRadius: 8,
    alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 6,
  },
});
