/** Compare the SSH request parser with the self-contained file operation used by the local provider. */
import { readFile, stat } from 'node:fs/promises'
import { Context } from '@deepseek-ai/cordis'
import { FsVersion } from '@deepseek-ai/dsh-fs'
import { LocalFileSystem } from '@deepseek-ai/dsh-fs-local'
import { expect, it, onTestFinished } from 'vitest'
import { targetSchema, writeBytesResultSchema, writeResultSchema } from '../src/schemas.ts'
import { createHelperHarness } from './fixtures/helper.ts'

it.skipIf(process.platform === 'win32')('applies the same write option rules locally and over SSH', async () => {
  const ssh = await createHelperHarness()
  onTestFinished(ssh.close)
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.use(LocalFileSystem, { cwd: ssh.root })
  const local = await ctx.fs.resolve('file')
  const target = await ssh.client.request('fs.resolve', { path: 'file' }, targetSchema)
  const path = `${ssh.root}/file`

  // Read-only policy exposes a missed SSH check as FS_SANDBOX_DENIED before the local provider can reject the options.
  const policy = { mode: 'read-only', workspaceRoot: ssh.root }
  const failure = {
    code: 'FS_INVALID_ARGUMENT',
    message: `cannot write "${path}": set createMode to an integer from 0o000 through 0o777 and put the write guard in options.expected`,
  }
  const invalidModes = [-1, 0.5, 0o1000, '644'].map(createMode => ({ createMode }))
  const invalidGuards = [
    null, { version: 'v' }, { kind: 'other' }, { kind: 'createIfAbsent', version: 'v' },
    { kind: 'replaceIfVersion' }, { kind: 'replaceIfVersion', version: 1 }, { kind: 'replaceIfVersion', version: 'v', extra: 0 },
  ].map(expected => ({ createMode: 0o600, expected }))
  for (const options of [undefined, null, {}, ...invalidModes, ...invalidGuards, { createMode: 0o644, kind: 'createIfAbsent' }]) {
    // @ts-expect-error An untyped plugin can pass the same malformed options as an SSH client.
    await expect(ctx.fs.writeText(local, 'x', options)).rejects.toMatchObject(failure)
    await expect(ssh.client.request('fs.write', { target, content: 'x', options, policy }, writeResultSchema))
      .rejects.toMatchObject(failure)
    await expect(ssh.client.request('fs.writeBytes', { target, data: 'AA==', options, policy }, writeBytesResultSchema))
      .rejects.toMatchObject(failure)
  }
  await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' })

  await ctx.fs.writeText(local, 'original', { createMode: 0o640 })
  const writable = { mode: 'workspace-write', workspaceRoot: ssh.root }
  for (const { options, code } of [
    { options: { createMode: 0o000, expected: { kind: 'createIfAbsent' } }, code: 'FS_NOT_OBSERVED' },
    { options: { createMode: 0o777, expected: { kind: 'replaceIfVersion', version: FsVersion('stale') } }, code: 'FS_STALE_VERSION' },
  ] as const) {
    await expect(ctx.fs.writeText(local, 'x', options)).rejects.toMatchObject({ code })
    await expect(ssh.client.request('fs.write', { target, content: 'x', options, policy: writable }, writeResultSchema))
      .rejects.toMatchObject({ code })
  }
  expect(await readFile(path, 'utf8')).toBe('original')
})
