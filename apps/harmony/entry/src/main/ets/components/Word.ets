export interface Definition {
  word: string
  phonetic: string
  meaning: string
  base: string
}

export function englishKey(input: string): string {
  const word = input.toLowerCase().replace(/’/g, "'").replace(/[\u2010\u2011]/g, '-')
  return word.length <= 48 && /^[a-z]+(?:['-][a-z]+)*$/.test(word) ? word : ''
}

// Same sorted ECDICT rows and lemma rules as packages/api-client/src/words.ts.
export function lookup(rows: string[], word: string): Definition | null {
  let lo = 0
  let hi = rows.length
  const key = word + '\t'
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (rows[mid] < key) lo = mid + 1
    else hi = mid
  }
  if (!rows[lo]?.startsWith(key)) return null
  const fields = rows[lo].split('\t')
  return { word, phonetic: fields[1], meaning: fields[2], base: fields[3] ?? '' }
}

export function definitionText(entries: Definition[]): string {
  return entries.map((item: Definition) =>
    item.word + (item.phonetic ? '  ' + item.phonetic : '') + '\n' + item.meaning).join('\n\n')
}
