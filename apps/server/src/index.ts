import { buildApp } from './app.js';
import { config } from './config.js';
import { pool } from './db/index.js';

const app = await buildApp();
await app.listen({ port: config.PORT, host: '0.0.0.0' });
app.log.info(`folio server listening on :${String(config.PORT)}`);

let shuttingDown = false;
for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    if (shuttingDown) return;
    shuttingDown = true;
    app.log.info(`server received ${sig}, shutting down`);
    void app
      .close()
      .then(async () => {
        await pool.end();
        process.exit(0);
      })
      .catch((err: unknown) => {
        app.log.error(err);
        process.exit(1);
      });
  });
}
