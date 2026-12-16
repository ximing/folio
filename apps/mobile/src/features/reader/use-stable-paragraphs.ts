import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReadingParagraph } from './reading-paragraphs.js';

// Hold the rendered text under the finger while new batches continue to cache.
export function useStableParagraphs(paragraphs: readonly ReadingParagraph[]) {
  const [snapshot, setSnapshot] = useState<readonly ReadingParagraph[] | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const freeze = useCallback(() => {
    clearTimeout(timer.current);
    setSnapshot(prev => prev ?? paragraphs);
  }, [paragraphs]);
  const resume = useCallback((delay = 0) => {
    clearTimeout(timer.current);
    if (delay) timer.current = setTimeout(() => setSnapshot(null), delay);
    else setSnapshot(null);
  }, []);
  useEffect(() => () => clearTimeout(timer.current), []);
  return { displayed: snapshot ?? paragraphs, freeze, resume };
}
