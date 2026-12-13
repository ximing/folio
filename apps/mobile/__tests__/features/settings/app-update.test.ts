import { describe, expect, it } from 'vitest';
import {
  formatProgress,
  isForcedUpdate,
  isNewerRelease,
  progressRatio,
} from '../../../src/features/settings/app-update';

describe('app-update helpers', () => {
  it('compares versionCode for newer and forced updates', () => {
    expect(isNewerRelease(100, 101)).toBe(true);
    expect(isNewerRelease(101, 101)).toBe(false);
    expect(isNewerRelease(102, 101)).toBe(false);

    expect(isForcedUpdate(100, 105)).toBe(true);
    expect(isForcedUpdate(105, 105)).toBe(false);
    expect(isForcedUpdate(106, 105)).toBe(false);
    expect(isForcedUpdate(100, undefined)).toBe(false);
  });

  it('formats download progress and ratio', () => {
    expect(formatProgress(0, 0)).toBe('');
    expect(formatProgress(25, 100)).toBe('25%');
    expect(formatProgress(100, 100)).toBe('100%');
    expect(formatProgress(120, 100)).toBe('100%');

    expect(progressRatio(0, 0)).toBe(0);
    expect(progressRatio(25, 100)).toBe(0.25);
    expect(progressRatio(150, 100)).toBe(1);
    expect(progressRatio(-10, 100)).toBe(0);
  });
});
