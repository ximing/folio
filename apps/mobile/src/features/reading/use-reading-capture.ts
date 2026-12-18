import { useCallback, useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { useAuth } from '../../services/auth.service.js';
import { readingCapture } from './runtime.js';

/** Counts effective reading only while this screen is focused and the app is in the foreground. */
export function useReadingCapture() {
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const userRef = useRef(userId);
  const previousUser = useRef<string | null>(null);
  const focused = useRef(false);
  const appActive = useRef(AppState.currentState === 'active');
  userRef.current = userId;

  const apply = useCallback(() => {
    const id = userRef.current;
    if (!id) return;
    const capture = readingCapture(id);
    capture.setAppActive(appActive.current);
    capture.setFocused(focused.current);
  }, []);

  useEffect(() => {
    const previous = previousUser.current;
    if (previous && previous !== userId) {
      const capture = readingCapture(previous);
      capture.setFocused(false);
      capture.setAppActive(false);
    }
    previousUser.current = userId;
    if (!userId) return;
    const capture = readingCapture(userId);
    capture.setAppActive(appActive.current);
    capture.setFocused(focused.current);
  }, [userId]);

  useFocusEffect(useCallback(() => {
    focused.current = true;
    apply();
    const timer = setInterval(() => {
      const id = userRef.current;
      if (!id || !focused.current) return;
      readingCapture(id).tick();
    }, 5_000);
    return () => {
      focused.current = false;
      apply();
      clearInterval(timer);
    };
  }, [apply]));

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      appActive.current = state === 'active';
      apply();
    });
    return () => sub.remove();
  }, [apply]);

  return useCallback((bookId: string, chapterIndex: number, paragraphIndex?: number) => {
    const id = userRef.current;
    if (!id) return;
    readingCapture(id).note(bookId, chapterIndex, paragraphIndex);
  }, []);
}
