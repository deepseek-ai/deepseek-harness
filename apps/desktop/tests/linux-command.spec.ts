/** Linux AppImage commands own a user script, never the mounted runtime. */
import { execFile } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { expect, it, onTestFinished } from 'vitest'
import { inspectFileCommand, installFileCommand, removeFileCommand } from '../src/command-installation.ts'
import { installLinuxAppImageEntry } from '../src/linux-appimage-entry.ts'
import { linuxCommandOptions } from '../src/linux-command.ts'

async function fixture() {
  const home = await mkdtemp(join(tmpdir(), "dsh 中文 ' $& "))
  onTestFinished(() => rm(home, { recursive: true, force: true }))
  const image = join(home, 'first.AppImage')
  const data = join(home, 'custom data')
  const link = join(data, 'deepseek-harness', 'launch')
  await mkdir(join(data, 'deepseek-harness'), { recursive: true })
  await symlink(image, link)
  await writeFile(image, '#!/bin/bash\n[[ $1 == --appimage-mount && ! -v APPIMAGE_EXTRACT_AND_RUN && ! -v TARGET_APPIMAGE && -z $(trap -p TERM) ]] || exit 1\necho "$TEST_MOUNT"\nexec sleep 30\n', { mode: 0o755 })
  const options = await linuxCommandOptions(home, image, data, 'install')
  const install = async () => installFileCommand(options, (await inspectFileCommand(options)).fingerprint)
  return { home, data, link, image, options, install }
}

it.runIf(process.platform === 'linux')('preserves the previous command through repair and removal even after the AppImage disappears', async () => {
  const { home, link, image, data, options, install } = await fixture()
  await mkdir(join(home, '.local', 'bin'), { recursive: true })
  await writeFile(options.destination, 'previous')
  expect(await install()).toMatchObject({ managed: true, available: true })
  expect(await install()).toMatchObject({ managed: true, available: true })
  await unlink(image)
  await unlink(link)
  const remove = await linuxCommandOptions(home, image, data, 'remove')
  const broken = await inspectFileCommand(remove)
  expect(broken).toMatchObject({ managed: true, available: false })
  await removeFileCommand(remove, broken.fingerprint)
  expect(await readFile(options.destination, 'utf8')).toBe('previous')
})

it.runIf(process.platform === 'linux')('rejects a stale desktop target and preserves user edits to the command', async () => {
  const { home, data, options, install } = await fixture()
  await expect(linuxCommandOptions(home, '/other.AppImage', data, 'install')).rejects.toMatchObject({ code: 'ESTALE' })
  const installed = await install()
  await writeFile(options.destination, 'replacement')
  await expect(removeFileCommand(options, installed.fingerprint)).rejects.toMatchObject({ code: 'ESTALE' })
  expect((await inspectFileCommand(options)).managed).toBe(false)
  expect(await readFile(options.destination, 'utf8')).toBe('replacement')
})

it.runIf(process.platform === 'linux')('resets SIGTERM for the mount, forwards CLI arguments and exit status, and diagnoses a missing image', async () => {
  const { home, image, options, install } = await fixture()
  const bin = join(home, 'resources/runtime/cli/bin')
  await mkdir(bin, { recursive: true })
  await writeFile(join(bin, 'dsh'), '#!/bin/bash\nprintf "%s\\n" "$PWD" "$@" "$APPIMAGE_EXTRACT_AND_RUN" "$TARGET_APPIMAGE"\nexit 42\n', { mode: 0o755 })
  await install()
  const run = () => promisify(execFile)('/usr/bin/env', ['--ignore-signal=TERM', options.destination, 'a b', '$HOME'], {
    cwd: home, env: { TEST_MOUNT: home, APPIMAGE_EXTRACT_AND_RUN: '1', TARGET_APPIMAGE: 'other' },
  })
  await expect(run()).rejects.toMatchObject({ code: 42, stdout: home + '\na b\n$HOME\n1\nother\n', stderr: '' })
  await chmod(image, 0o600)
  await expect(run()).rejects.toMatchObject({ code: 127, stdout: '', stderr: 'dsh: AppImage unavailable. Launch DeepSeek Harness from its new location or repair the command.\n' })
})

it.runIf(process.platform === 'linux').each(['direct', 'alias'])('protects the AppImage at the command path (%s) before and after confirmation', async (mode) => {
  const { home, link, options } = await fixture()
  const bin = join(home, '.local', 'bin')
  await mkdir(bin, { recursive: true })
  await writeFile(options.destination, 'AppImage', { mode: 0o755 })
  const before = await inspectFileCommand(options)
  const alias = join(home, 'alias')
  await symlink(bin, alias)
  await unlink(link)
  await symlink(mode === 'direct' ? options.destination : join(alias, 'dsh'), link)
  await expect(inspectFileCommand(options)).rejects.toMatchObject({ code: 'EIMAGECONFLICT' })
  await expect(installFileCommand(options, before.fingerprint)).rejects.toMatchObject({ code: 'EIMAGECONFLICT' })
  expect(await readFile(link, 'utf8')).toBe('AppImage')
})

it.runIf(process.platform === 'linux').each(['missing', 'file', 'directory'])('allows removal when launch is %s', async (kind) => {
  const { home, image, data, link, install } = await fixture()
  const installed = await install()
  await unlink(link)
  if (kind === 'file') await writeFile(link, 'user')
  if (kind === 'directory') await mkdir(link)
  const options = await linuxCommandOptions(home, image, data, 'inspect')
  expect(options.registrationError).toBe(kind === 'missing' ? 'ENOENT' : 'EINVAL')
  expect((await inspectFileCommand(options)).managed).toBe(true)
  await expect(linuxCommandOptions(home, image, data, 'install')).rejects.toMatchObject({ code: kind === 'missing' ? 'ENOREGISTRATION' : 'ELAUNCHERCONFLICT', message: link })
  const remove = await linuxCommandOptions(home, image, data, 'remove')
  expect((await removeFileCommand(remove, installed.fingerprint)).managed).toBe(false)
})

it.runIf(process.platform === 'linux').each(['file', 'broken link'])('installs dsh alongside a user desktop %s', async (kind) => {
  const { home, image, data, link } = await fixture()
  await unlink(link)
  const entry = join(data, 'applications/deepseek-harness.desktop')
  await mkdir(join(data, 'applications'))
  if (kind === 'file') await writeFile(entry, 'custom')
  else await symlink('missing.desktop', entry)
  await installLinuxAppImageEntry(data, image, home, async () => { throw new Error('unexpected MIME refresh') })
  const options = await linuxCommandOptions(home, image, data, 'install')
  const state = await installFileCommand(options, (await inspectFileCommand(options)).fingerprint)
  expect(state).toMatchObject({ managed: true, available: true })
  expect(await readFile(options.destination, 'utf8')).toContain('--appimage-mount')
})
