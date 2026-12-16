import { copyFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadSources } from '@folio/source-engine';

export const fixtureDir = fileURLToPath(new URL('../../../../tests/fixtures/', import.meta.url));
export const testSources = loadSources(fixtureDir);

export async function installTestSources(dataDir: string) {
  const dir = join(dataDir, 'sources');
  await mkdir(dir, { recursive: true });
  await copyFile(join(fixtureDir, 'mock-library.json'), join(dir, 'test.json'));
}
