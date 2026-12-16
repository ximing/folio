import { fileURLToPath } from 'node:url';
import { loadSources } from '../rules.js';

const fixtureDir = fileURLToPath(new URL('../../../../tests/fixtures/', import.meta.url));
export const testSources = loadSources(fixtureDir);
