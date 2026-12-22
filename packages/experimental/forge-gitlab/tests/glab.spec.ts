import { chmod, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { absentOnWindows, GlabMissingError, GlabOutputLimitError, GlabTimeoutError, GlabUnavailableError, glabRunner } from '../src/glab.ts'

/** Whether the spec runs on Windows, read before a case replaces `process.platform`. */
const WINDOWS = process.platform === 'win32'

let root = ''

/**
 * Make the runner take its Windows path. On another system a script that reads its standard input and exits 0 stands
 * in for `cmd.exe`, so a run that execa starts through it resolves.
 */
async function asOnWindows(): Promise<void> {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  if (WINDOWS) return
  const shell = join(root, 'comspec')
  await writeFile(shell, '#!/bin/sh\ncat > /dev/null\n', { mode: 0o755 })
  vi.stubEnv('comspec', shell)
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'dsh-forge-glab-'))
})

afterEach(async () => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  await rm(root, { recursive: true, force: true })
})

/** A POSIX stand-in for glab whose first argument selects its behavior. */
async function fakeGlab(): Promise<string> {
  const path = join(root, 'glab')
  await writeFile(path, [
    '#!/bin/sh',
    'case "$1" in',
    '  echo) printf "%s|" "$@"; printf "\\nprompt=%s update=%s telemetry=%s host=%s repo=%s token=%s cwd=%s\\n" "$GLAB_NO_PROMPT" "$GLAB_CHECK_UPDATE" "$GLAB_SEND_TELEMETRY" "${GITLAB_HOST:-unset}" "${GITLAB_REPO:-unset}" "${GITLAB_TOKEN:-unset}" "$(pwd -P)" ;;',
    '  input) cat ;;',
    '  file) printf "line\\n\\n" ;;',
    '  fail) echo oops >&2; exit 3 ;;',
    // exec, so the deadline kill reaches the process holding the pipes.
    '  sleep) exec sleep 5 ;;',
    '  big) head -c 5000 /dev/zero | tr "\\0" x ;;',
    'esac',
    '',
  ].join('\n'))
  await chmod(path, 0o755)
  return path
}

describe.skipIf(process.platform === 'win32')('glab runner', () => {
  it('delivers request JSON through stdin without interpreting shell syntax', async () => {
    const run = glabRunner({ glabCommand: await fakeGlab(), timeoutMs: 5_000, maxOutputBytes: 10_000 })
    const body = JSON.stringify({ query: 'query { currentUser { username } }', note: '`$(secret)` 检查' })
    await expect(run(['input'], new AbortController().signal, body)).resolves.toEqual({ exitCode: 0, stdout: body, stderr: '' })
  })

  it('keeps the final newlines of a raw file read', async () => {
    const run = glabRunner({ glabCommand: await fakeGlab(), timeoutMs: 5_000, maxOutputBytes: 10_000 })

    await expect(run(['file'], new AbortController().signal)).resolves.toEqual({ exitCode: 0, stdout: 'line\n\n', stderr: '' })
  })

  it('runs glab in the temporary directory without variables that redirect it to another host or repository', async () => {
    vi.stubEnv('GITLAB_HOST', 'elsewhere.test')
    vi.stubEnv('GITLAB_REPO', 'other/repo')
    vi.stubEnv('GITLAB_TOKEN', 'secret-token')
    const run = glabRunner({ glabCommand: await fakeGlab(), timeoutMs: 5_000, maxOutputBytes: 10_000 })

    await expect(run(['echo', 'a b', '--flag'], new AbortController().signal)).resolves.toEqual({
      exitCode: 0,
      stdout: `echo|a b|--flag|\nprompt=1 update=false telemetry=false host=unset repo=unset token=unset cwd=${await realpath(tmpdir())}\n`,
      stderr: '',
    })
  })

  it('returns a nonzero exit code with its stderr', async () => {
    const run = glabRunner({ glabCommand: await fakeGlab(), timeoutMs: 5_000, maxOutputBytes: 10_000 })

    await expect(run(['fail'], new AbortController().signal)).resolves.toEqual({ exitCode: 3, stdout: '', stderr: 'oops\n' })
  })

  it('rejects when glab outlives the timeout', async () => {
    const run = glabRunner({ glabCommand: await fakeGlab(), timeoutMs: 100, maxOutputBytes: 10_000 })

    const result = run(['sleep'], new AbortController().signal)

    await expect(result).rejects.toBeInstanceOf(GlabTimeoutError)
    await expect(result).rejects.toThrow('glab sleep timed out after 100ms')
  })

  it('rejects with the abort reason when cancelled', async () => {
    const run = glabRunner({ glabCommand: await fakeGlab(), timeoutMs: 5_000, maxOutputBytes: 10_000 })
    const controller = new AbortController()
    setTimeout(() => { controller.abort(new Error('stop requested')) }, 50)

    await expect(run(['sleep'], controller.signal)).rejects.toThrow('stop requested')
  })

  it('rejects output beyond maxOutputBytes', async () => {
    const run = glabRunner({ glabCommand: await fakeGlab(), timeoutMs: 5_000, maxOutputBytes: 1_000 })

    const result = run(['big'], new AbortController().signal)

    await expect(result).rejects.toBeInstanceOf(GlabOutputLimitError)
    await expect(result).rejects.toThrow('glab big output exceeds maxOutputBytes')
  })

  it('reports a missing executable apart from one that is found and cannot start', async () => {
    const missing = join(root, 'missing-glab')
    const absent = glabRunner({ glabCommand: missing, timeoutMs: 5_000, maxOutputBytes: 1_000 })(['api', 'user'], new AbortController().signal)
    await expect(absent).rejects.toBeInstanceOf(GlabMissingError)
    await expect(absent).rejects.toThrow(`glab was not found: ${missing}`)

    // A file without the execute permission is found; the message names the cause and leaves out the arguments.
    const plain = join(root, 'plain-glab')
    await writeFile(plain, '')
    const refused = glabRunner({ glabCommand: plain, timeoutMs: 5_000, maxOutputBytes: 1_000 })(['api', 'user'], new AbortController().signal)
    await expect(refused).rejects.toBeInstanceOf(GlabUnavailableError)
    await expect(refused).rejects.not.toBeInstanceOf(GlabMissingError)
    await expect(refused).rejects.toThrow(/^glab could not start: spawn \S+plain-glab EACCES$/)
  })

  it('reports a bare name whose file on PATH lacks the execute permission as a failed start, not as missing', async () => {
    await writeFile(join(root, 'dsh-forge-gitlab-spec-plain-glab'), '')
    vi.stubEnv('PATH', `${root}:/usr/bin:/bin`)

    const refused = glabRunner({ glabCommand: 'dsh-forge-gitlab-spec-plain-glab', timeoutMs: 5_000, maxOutputBytes: 1_000 })(['auth', 'status'], new AbortController().signal)

    await expect(refused).rejects.not.toBeInstanceOf(GlabMissingError)
    await expect(refused).rejects.toThrow('glab could not start: spawn dsh-forge-gitlab-spec-plain-glab EACCES')
  })
})

describe('glab runner missing tool on Windows', () => {
  const signal = new AbortController().signal

  it.each([
    ['a bare name', (): string => 'dsh-forge-gitlab-spec-absent-glab'],
    ['a path', (): string => join(root, 'absent-glab')],
  ])('reports %s that names no file as missing before any process starts', async (_, command) => {
    await asOnWindows()
    const run = glabRunner({ glabCommand: command(), timeoutMs: 30_000, maxOutputBytes: 10_000 })

    const absent = run(['auth', 'status'], signal)

    // A run that reached `cmd.exe`, or its stand-in, would resolve with an exit code.
    await expect(absent).rejects.toBeInstanceOf(GlabMissingError)
    await expect(absent).rejects.toThrow(`glab was not found: ${command()}`)
  }, 60_000)

  it('starts a command the lookup finds', async () => {
    await asOnWindows()
    // Node stands in for glab: it is an executable file on every system.
    const run = glabRunner({ glabCommand: process.execPath, timeoutMs: 30_000, maxOutputBytes: 10_000 })

    await expect(run(['--version'], signal)).resolves.toMatchObject({ exitCode: 0 })
  }, 60_000)

  it('looks a command up in the PATH and the working directory of the child', async () => {
    const node = basename(process.execPath)
    const bin = dirname(process.execPath)

    await expect(absentOnWindows(node, { PATH: bin }, root)).resolves.toBe(false)
    // Environment names compare without case on Windows.
    await expect(absentOnWindows(node, { Path: bin }, root)).resolves.toBe(false)
    await expect(absentOnWindows(node, {}, root)).resolves.toBe(true)
    await expect(absentOnWindows(process.execPath, {}, root)).resolves.toBe(false)
    // A relative PATH entry is resolved against the child's directory, which is the temporary directory, not the Host's.
    await expect(absentOnWindows(node, { PATH: basename(bin) }, dirname(bin))).resolves.toBe(false)
    await expect(absentOnWindows(node, { PATH: basename(bin) }, root)).resolves.toBe(true)
  })

  it('finds a command that names its extension, with and without PATHEXT', async () => {
    await writeFile(join(root, 'glab.cmd'), '', { mode: 0o755 })

    await expect(absentOnWindows('glab.cmd', { PATH: root }, tmpdir())).resolves.toBe(false)
    await expect(absentOnWindows('glab.cmd', { PATH: root, PATHEXT: '.EXE' }, tmpdir())).resolves.toBe(false)
    await expect(absentOnWindows('glab', { PATH: root, PATHEXT: '.EXE' }, tmpdir())).resolves.toBe(true)
  })

  it.runIf(WINDOWS)('finds a command in a PATH entry wrapped in double quotes', async () => {
    await expect(absentOnWindows(basename(process.execPath), { PATH: `"${dirname(process.execPath)}"` }, root)).resolves.toBe(false)
  })
})
