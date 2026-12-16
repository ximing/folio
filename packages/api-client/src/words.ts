import { loadLetter } from '../dictionary/index.js';
export { dictionaryLicense } from '../dictionary/index.js';

export interface WordDefinition {
  word: string;
  phonetic: string;
  meaning: string;
}
export interface WordLookup {
  entry?: WordDefinition;
  lemma?: WordDefinition;
}

// Preserve punctuation and whitespace verbatim so reading offsets never move.
export function englishTokens(text: string) {
  return text.split(/([A-Za-z]+(?:['’\u2010\u2011-][A-Za-z]+)*)/g);
}

export function normalizeWord(word: string) {
  return word.toLowerCase().replace(/’/g, "'").replace(/[\u2010\u2011]/g, '-');
}

async function find(word: string) {
  const rows = await loadLetter(word[0]);
  let lo = 0;
  let hi = rows.length;
  const key = word + '\t';
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (rows[mid] < key) lo = mid + 1;
    else hi = mid;
  }
  if (!rows[lo]?.startsWith(key)) return;
  const [, phonetic, meaning, base] = rows[lo].split('\t');
  return { entry: { word, phonetic, meaning }, base };
}

export async function lookupEnglishWord(input: string): Promise<WordLookup> {
  const word = normalizeWord(input);
  if (word.length > 48 || !/^[a-z]+(?:['-][a-z]+)*$/.test(word)) return {};
  const hit = await find(word);
  const base = hit?.base || (!hit && word.endsWith("'s") ? word.slice(0, -2) : '');
  const lemma = base ? (await find(base))?.entry : undefined;
  return { entry: hit?.entry, lemma };
}

// Intersect search highlights with whole tokens. A partial search for "run"
// still lets the reader look up "running" and multi-word matches stay marked.
export function wordRuns(text: string, query: string) {
  const needle = query.trim().toLowerCase();
  const lower = needle ? text.toLowerCase() : '';
  let match = needle ? lower.indexOf(needle) : -1;
  let offset = 0;
  return englishTokens(text).map((token, index) => {
    const end = offset + token.length;
    const parts: Array<{ text: string; marked: boolean }> = [];
    while (match !== -1 && match < end) {
      if (match > offset) parts.push({ text: text.slice(offset, match), marked: false });
      const stop = match + needle.length;
      parts.push({ text: text.slice(Math.max(match, offset), Math.min(stop, end)), marked: true });
      offset = Math.min(stop, end);
      if (stop > end) break;
      match = lower.indexOf(needle, stop);
    }
    if (end > offset) parts.push({ text: text.slice(offset, end), marked: false });
    offset = end;
    return { token, word: index % 2 === 1 && token.length <= 48, parts };
  }).filter(run => run.token);
}
