export interface GuessedBookMeta {
  title: string;
  author: string;
}

function cleanValue(value: string | undefined, maxLen: number): string {
  if (!value) return '';
  const cleaned = value.trim().replace(/^《|》$/g, '').trim();
  return [...cleaned].slice(0, maxLen).join('');
}

/**
 * Guesses book title and author from an uploaded `.txt` filename.
 * Mirrors the server's filename heuristics so upload forms pre-fill accurately.
 */
export function guessBookMetadataFromFilename(filename: string): GuessedBookMeta {
  const base = filename
    .replace(/^.*[\\/]/, '')
    .replace(/\.txt$/i, '')
    .trim();

  if (!base) {
    return { title: '', author: '' };
  }

  // 《仙逆》作者：耳根 / 《仙逆》- 耳根 / 《仙逆》
  const bookMark = base.match(
    /^《([^》]+)》\s*(?:(?:作者|著)\s*[：:]\s*|[-—–_]\s*|by\s+)?(.*)$/i,
  );
  if (bookMark) {
    const title = cleanValue(bookMark[1], 200);
    const tail = (bookMark[2] ?? '').replace(/^(?:作者|著)\s*[：:]\s*/, '').trim();
    return { title, author: cleanValue(tail, 120) };
  }

  // 仙逆 (作者：耳根) / 仙逆（耳根）
  const parenMatch = base.match(/^(.+?)\s*[（(](?:(?:作者|著)\s*[：:]\s*)?([^)）]+)[)）]$/);
  if (parenMatch) {
    return {
      title: cleanValue(parenMatch[1], 200),
      author: cleanValue(parenMatch[2], 120),
    };
  }

  // 仙逆 - 耳根 / 仙逆_耳根 / 仙逆—耳根
  const sepMatch = base.match(
    /^(.+?)\s*(?:\s+[-—–]\s+|[-—–_])\s*(?:(?:作者|著)\s*[：:]\s*)?(.+)$/,
  );
  if (sepMatch && sepMatch[1] && sepMatch[2]) {
    return {
      title: cleanValue(sepMatch[1], 200),
      author: cleanValue(sepMatch[2], 120),
    };
  }

  return {
    title: cleanValue(base, 200),
    author: '',
  };
}
