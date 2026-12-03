import tsconfigPaths from 'vite-tsconfig-paths'
import { defineConfig } from 'vitest/config'
import { standardDecoratorPlugin, vitestExecArgv } from '../../../vitest.shared.ts'

// Live checks against the real Telegram network: `DSH_TELEGRAM_BOT_TOKEN` (and the chats in `tests/live/harness.ts`)
// select the account. Not part of `pnpm run test`; run with `pnpm vitest run --config vendor/im/adapter-telegram/vitest.live.config.ts`.
export default defineConfig({
  root: new URL('../../..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'),
  plugins: [tsconfigPaths({ projects: ['./tsconfig.base.json'] }), standardDecoratorPlugin()],
  test: {
    execArgv: vitestExecArgv,
    include: ['vendor/im/adapter-telegram/tests/live/**/*.live.ts'],
    testTimeout: 600_000,
    hookTimeout: 120_000,
    fileParallelism: false,
  },
})
