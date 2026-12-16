import { describe, expect, it } from 'vitest';
import { readerThemes, themes } from '../../src/theme/palette.js';

function luminance(hex: string) {
  const channels = [1, 3, 5].map((start) => {
    const channel = Number.parseInt(hex.slice(start, start + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

function contrast(first: string, second: string) {
  const a = luminance(first);
  const b = luminance(second);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

describe('Folio reading contrast', () => {
  for (const paper of Object.values(readerThemes)) {
    it(`keeps ${paper.id} body, captions and search matches legible`, () => {
      expect(contrast(paper.text, paper.sheetBg)).toBeGreaterThanOrEqual(7);
      expect(contrast(paper.muted, paper.sheetBg)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(paper.markText, paper.markBg)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(paper.onAccent, paper.accent)).toBeGreaterThanOrEqual(4.5);
    });
  }

  for (const theme of Object.values(themes)) {
    it(`checks foregrounds on ${theme.scheme} panels and primary actions`, () => {
      for (const bg of [theme.bgCanvas, theme.bgCard]) {
        expect(contrast(theme.fgPrimary, bg)).toBeGreaterThanOrEqual(7);
        expect(contrast(theme.fgSecondary, bg)).toBeGreaterThanOrEqual(4.5);
        expect(contrast(theme.accent, bg)).toBeGreaterThanOrEqual(4.5);
      }
      expect(contrast(theme.fgOnAccent, theme.accent)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(theme.fgOnAccent, theme.danger)).toBeGreaterThanOrEqual(4.5);
    });
  }
});
