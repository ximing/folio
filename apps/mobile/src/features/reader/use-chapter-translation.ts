import { useEffect, useMemo, useState } from 'react';
import { translateChapterParagraphs } from '@folio/api-client';
import {
  splitTranslationParagraphs, type ChapterDetail, type TranslationMode,
} from '@folio/dto';
import { client } from '../../lib/api.js';
import { humanError } from '../../lib/errors.js';
import type { Direction } from '../settings/translation-input.js';
import { readingParagraphs } from './reading-paragraphs.js';

interface TranslationResult {
  chapter: ChapterDetail;
  direction: Direction;
  lines: string[];
  error?: string;
}

const EMPTY: string[] = [];

export function useChapterTranslation(chapter: ChapterDetail | null) {
  const [mode, setMode] = useState<TranslationMode>('original');
  const [direction, setDirection] = useState<Direction | null>(null);
  const [result, setResult] = useState<TranslationResult | null>(null);
  const [attempt, setAttempt] = useState(0);

  function apply(next: TranslationMode, pair?: Direction) {
    setMode(next);
    // Keep the same request when only changing between bilingual and translated.
    setDirection(current => {
      if (next === 'original') return null;
      if (!pair || (pair.sourceLanguage === current?.sourceLanguage &&
          pair.targetLanguage === current.targetLanguage)) return current;
      return { sourceLanguage: pair.sourceLanguage, targetLanguage: pair.targetLanguage };
    });
  }

  const source = useMemo(() => chapter
    ? splitTranslationParagraphs(chapter.content, chapter.title)
    : EMPTY, [chapter]);

  useEffect(() => {
    if (!chapter || !direction || !source.length) {
      setResult(null);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    let lines = EMPTY;
    void translateChapterParagraphs(client, chapter, direction, signal, translated => {
      if (signal.aborted) return;
      lines = translated;
      setResult({ chapter, direction, lines });
    }).catch(err => {
      if (!signal.aborted) {
        setResult({ chapter, direction, lines, error: humanError(err, '翻译失败') });
      }
    });
    return () => controller.abort();
  }, [chapter, direction, source, attempt]);

  const current = result?.chapter === chapter && result.direction === direction ? result : null;
  const translated = current?.lines ?? EMPTY;
  const paragraphs = useMemo(() => readingParagraphs(source, translated, mode),
    [mode, source, translated]);

  return {
    paragraphs, mode, direction, apply,
    error: current?.error,
    pending: !!direction && translated.length < source.length,
    completed: translated.length,
    total: source.length,
    retry() {
      setResult(null);
      setAttempt(n => n + 1);
    },
  };
}
