import { appTasks } from '@ohos/hvigor-ohos-plugin';
import { gunzipSync } from 'node:zlib';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Keep one source of truth with Web and Android. Generate raw resources for
// IDE builds too. Avoid touching unchanged files on incremental builds.
const source = resolve(__dirname, '../../packages/api-client/dictionary');
const dest = resolve(__dirname, 'entry/src/main/resources/rawfile/dictionary');
mkdirSync(dest, { recursive: true });
function emit(name: string, content: string) {
  const path = resolve(dest, name);
  try {
    if (readFileSync(path, 'utf8') === content) return;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  writeFileSync(path, content);
}
const shards = new Map<string, string[]>();
for (const row of gunzipSync(readFileSync(resolve(source, 'ecdict.tsv.gz'))).toString('utf8').trimEnd().split('\n')) {
  const letter = row[0];
  if (!/^[a-z]$/.test(letter)) throw new Error('Invalid dictionary shard');
  if (!shards.has(letter)) shards.set(letter, []);
  shards.get(letter)!.push(row);
}
for (const [letter, rows] of shards) emit(letter + '.tsv', rows.join('\n'));
emit('LICENSE.txt', readFileSync(resolve(source, 'LICENSE'), 'utf8'));

export default { system: appTasks, plugins: [] };
