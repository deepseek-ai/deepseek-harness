import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { promisify } from 'node:util'
import { it } from 'vitest'
import { implementationArgs, resolveCompiler } from '../../../../scripts/typescript-compiler.ts'

const runCompiler = promisify(execFile)
const built = existsSync(new URL('../lib/index.js', import.meta.url))

it.skipIf(!built)('requires a runtime Agent when a consumer imports only the testing subpath', { retry: 0 }, async ({ signal }) => {
  const args = implementationArgs(resolveCompiler(), [
    '--ignoreConfig', '--noEmit', '--strict', '--module', 'NodeNext', '--target', 'es2024',
    '--skipLibCheck', '--types', 'node', 'fixtures/testing-consumer.mts',
  ])
  await runCompiler(process.execPath, args, { cwd: import.meta.dirname, signal })
})
