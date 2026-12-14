/** Worker-thread entry for TypeScript source runs; built `lib/daemon.js` runs the same handler from `daemon-entry.ts`. */
/* v8 ignore file -- worker thread entry; source composition and daemon tests exercise it. */
import { parentPort } from 'node:worker_threads'
import { runWorker } from './worker-loop.ts'

if (parentPort !== null) {
  const handlers = runWorker(parentPort)
  process.on('uncaughtException', handlers.uncaughtException)
  process.on('unhandledRejection', handlers.unhandledRejection)
}
