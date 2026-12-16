import type { TranslationMode } from '@folio/dto';

// Each source paragraph retains its index even while subsequent batches are pending.
export interface ReadingParagraph {
  text: string;
  parallel?: string;
}

export function readingParagraphs(
  source: readonly string[],
  translated: readonly (string | null)[],
  mode: TranslationMode,
): ReadingParagraph[] {
  return source.map((text, index) => {
    const target = translated[index];
    if (!target || mode === 'original') return { text };
    return mode === 'translated' ? { text: target } : { text, parallel: target };
  });
}
