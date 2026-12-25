/**
 * src/server.ts
 *
 * Entry point: builds the app and starts listening.
 */

import './env.js';
import { createApp } from './web/app.js';
import { appUrl } from './config.js';
import { startPulseScheduler } from './pulse/scheduler.js';
import { startDemoRefresh } from './db/refresh-demo.js';

const port = Number(process.env.PORT ?? 3000);
const app = createApp();

app.listen(port, () => {
  console.log(`Spendwise listening on port ${port} (public URL: ${appUrl()})`);
  startPulseScheduler();
  startDemoRefresh();
});
