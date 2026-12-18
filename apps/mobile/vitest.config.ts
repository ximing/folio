import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export default defineConfig({
  test: {
    environment: 'node',
    include: ['__tests__/**/*.test.ts'],
  },
  resolve: {
    alias: {
      // Shared package dist lags the source the Android client is built against.
      '@folio/dto': path.join(root, 'packages/dto/src/index.ts'),
      '@folio/api-client': path.join(root, 'packages/api-client/src/index.ts'),
    },
  },
});
