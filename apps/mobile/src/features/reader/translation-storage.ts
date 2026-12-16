import AsyncStorage from '@react-native-async-storage/async-storage';
import { digestStringAsync, CryptoDigestAlgorithm } from 'expo-crypto';
import { Directory, File, Paths } from 'expo-file-system';
import {
  bookTranslationPreferenceInputSchema, chapterFingerprint, splitTranslationParagraphs,
  type BookTranslationPreference, type CachedTranslations, type ChapterDetail,
} from '@folio/dto';

interface StoredPreference {
  value: BookTranslationPreference;
  dirty: boolean;
}

// No credentials, book titles or source text in paths or preference storage.
export function createTranslationStorage(server: string, account: string, bookId: string) {
  const namespace = digestStringAsync(CryptoDigestAlgorithm.SHA256, JSON.stringify([server, account, bookId]));
  const prefKey = async () => 'folio.translation.v1.' + await namespace;
  const folder = async () => new Directory(Paths.document, 'folio-translations', await namespace);
  return {
    async preference(): Promise<StoredPreference | null> {
      try {
        const raw = await AsyncStorage.getItem(await prefKey());
        if (!raw) return null;
        const { value, dirty } = JSON.parse(raw) as StoredPreference;
        const { cacheKey, ...input } = value;
        if (typeof cacheKey !== 'string' || !bookTranslationPreferenceInputSchema.safeParse(input).success) return null;
        return { value, dirty: dirty === true };
      } catch { return null; }
    },
    async remember(value: BookTranslationPreference | null, dirty = false) {
      try {
        const key = await prefKey();
        if (!value) return await AsyncStorage.removeItem(key);
        const { mode, sourceLanguage, targetLanguage, cacheKey } = value;
        await AsyncStorage.setItem(key, JSON.stringify({ value: { mode, sourceLanguage, targetLanguage, cacheKey }, dirty }));
      } catch { /* A full disk should not prevent reading. */ }
    },
    async clear() {
      const dir = await folder();
      if (dir.exists) dir.delete();
      await this.remember(null);
    },
    async chapter(chapter: ChapterDetail, preference: Omit<BookTranslationPreference, 'mode'>) {
      const { cacheKey, sourceLanguage, targetLanguage } = preference;
      const dir = await folder();
      const fingerprint = chapterFingerprint(chapter.content, chapter.title);
      const name = chapter.index + '-' + sourceLanguage + '-' + targetLanguage + '.json';
      return {
        async load(): Promise<CachedTranslations | undefined> {
          try {
            const file = new File(dir, name);
            if (!file.exists) return;
            const stored = JSON.parse(await file.text()) as CachedTranslations & { fingerprint: string };
            if (stored.cacheKey === cacheKey && stored.fingerprint === fingerprint &&
                Array.isArray(stored.lines) && stored.lines.length === splitTranslationParagraphs(chapter.content, chapter.title).length &&
                stored.lines.every(text => text === null || typeof text === 'string')) return stored;
          } catch { /* Ignore missing and incomplete files. */ }
        },
        save({ lines, cacheKey: key }: CachedTranslations) {
          if (!key || !lines.some(Boolean)) return;
          try {
            if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
            const file = new File(dir, name);
            file.write(JSON.stringify({ fingerprint, lines, cacheKey: key }));
          } catch { /* Server still stores successful translations. */ }
        },
      };
    },
  };
}
