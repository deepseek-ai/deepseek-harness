import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { promisify } from 'node:util'
import { it } from 'vitest'
import { implementationArgs, resolveCompiler } from '../../../../scripts/typescript-compiler.ts'

const runCompiler = promisify(execFile)
const built = existsSync(new URL('../lib/index.js', import.meta.url))

it.skipIf(!built)('requires a full runtime Agent when a consumer imports registerTestAgent from the testkit', { retry: 0 }, async ({ signal }) => {
  const args = implementationArgs(resolveCompiler(), [
    '--ignoreConfig', '--noEmit', '--strict', '--module', 'NodeNext', '--target', 'es2024',
    '--skipLibCheck', '--types', 'node', 'fixtures/register-test-agent-consumer.mts',
  ])
  await runCompiler(process.execPath, args, { cwd: import.meta.dirname, signal })
})
