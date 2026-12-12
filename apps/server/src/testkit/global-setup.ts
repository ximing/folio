import { assertMigrationsPresent, createIsolatedDb, dropIsolatedDb } from './isolated-db.js';

export interface IsolatedDbContext {
  available: boolean;
  schemaName?: string;
  reason?: string;
}

declare module 'vitest' {
  interface ProvidedContext {
    isolatedDb: IsolatedDbContext;
  }
}

interface GlobalSetupContextLike {
  provide: (key: 'isolatedDb', value: IsolatedDbContext) => void;
}

export default async function globalSetup({ provide }: GlobalSetupContextLike) {
  try {
    await assertMigrationsPresent();
    const iso = await createIsolatedDb('folio_t');
    provide('isolatedDb', { available: true, schemaName: iso.schemaName });
    await iso.pool.end();
    return async () => {
      await dropIsolatedDb(iso.schemaName).catch((err) => {
        console.error(`drop isolated schema ${iso.schemaName} failed`, err);
      });
    };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    console.error(`[testkit] isolated PG unavailable, DB tests will be skipped: ${reason}`);
    provide('isolatedDb', { available: false, reason });
    return undefined;
  }
}
