// Keep the dictionary out of Web's initial bundle. Metro embeds the same shards
// in the APK for offline reading. No remote downloads during a build.
import { gunzipSync } from 'node:zlib';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';

const output = new URL('./dist/', import.meta.url);
mkdirSync(output, { recursive: true });
const rows = gunzipSync(readFileSync(new URL('./ecdict.tsv.gz', import.meta.url))).toString('utf8').split('\n');
const buckets = Object.groupBy(rows, row => row[0]);
for (const [letter, entries] of Object.entries(buckets)) {
  if (!/^[a-z]$/.test(letter)) throw new Error('Invalid dictionary shard');
  writeFileSync(new URL(letter + '.js', output), 'export default ' + JSON.stringify(entries) + ';\n');
}

const notice = readFileSync(new URL('./LICENSE', import.meta.url), 'utf8');
writeFileSync(new URL('license.js', output), 'export default ' + JSON.stringify(notice) + ';\n');
