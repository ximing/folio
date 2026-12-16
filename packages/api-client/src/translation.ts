import {
  MAX_TRANSLATION_CHARS,
  MAX_TRANSLATION_SEGMENTS,
  translationSegments,
  type ChapterDetail,
  type TranslationBatchInput,
} from '@folio/dto';
import type { FolioClient } from './client.js';

export async function translateChapterParagraphs(
  client: Pick<FolioClient, 'translateBatch'>,
  chapter: ChapterDetail,
  direction: Pick<TranslationBatchInput, 'sourceLanguage' | 'targetLanguage'>,
  signal: AbortSignal,
  onProgress?: (translated: string[], total: number) => void,
): Promise<string[]> {
  const segments = translationSegments(chapter.content, chapter.title);
  const total = (segments.at(-1)?.paragraph ?? -1) + 1;
  const translated: string[] = [];
  const separator = ['zh', 'ja'].includes(direction.targetLanguage) ? '' : ' ';
  const checkAbort = () => {
    if (signal.aborted) throw Object.assign(new Error('已取消翻译'), { name: 'AbortError' });
  };

  const partial: string[] = [];
  for (let start = 0; start < segments.length;) {
    checkAbort();
    const paragraphs: string[] = [];
    let length = 0;
    for (let i = start; i < segments.length && paragraphs.length < MAX_TRANSLATION_SEGMENTS; i++) {
      const { text } = segments[i]!;
      if (length + text.length > MAX_TRANSLATION_CHARS) break;
      length += text.length;
      paragraphs.push(text);
    }
    const { translations } = await client.translateBatch(chapter.bookId, chapter.index, {
      start, paragraphs, sourceLanguage: direction.sourceLanguage, targetLanguage: direction.targetLanguage,
    }, signal);
    checkAbort();
    if (!Array.isArray(translations) || translations.length !== paragraphs.length ||
        translations.some(line => typeof line !== 'string' || !line.trim())) {
      throw new Error('译文段落不完整，请重试');
    }
    for (const text of translations) {
      partial.push(text.trim());
      start++;
      if (segments[start]?.paragraph !== segments[start - 1]!.paragraph) {
        translated.push(partial.join(separator));
        partial.length = 0;
      }
    }
    onProgress?.([...translated], total);
  }
  return translated;
}
