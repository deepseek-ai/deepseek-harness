import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { absentOnWindows, GhMissingError, GhOutputLimitError, GhTimeoutError, GhUnavailableError, ghRunner, graphqlCall } from '../src/gh.ts'
import { GitHubProvider } from '../src/provider.ts'
import { VIEWER_COUNT_QUERY, VIEWER_LIST_QUERY } from '../src/viewer.ts'
import { graphqlArgs } from './fixtures.ts'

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
  root = await mkdtemp(join(tmpdir(), 'dsh-forge-gh-'))
})

afterEach(async () => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  await rm(root, { recursive: true, force: true })
})

/** A POSIX stand-in for gh whose first argument selects its behavior. */
async function fakeGh(): Promise<string> {
  const path = join(root, 'gh')
  await writeFile(path, [
    '#!/bin/sh',
    'case "$1" in',
    '  echo) printf "%s|" "$@"; printf "\\nprompt=%s token=%s pager=[%s]\\n" "$GH_PROMPT_DISABLED" "${GH_TOKEN:-unset}" "$GH_PAGER" ;;',
    '  input) cat ;;',
    '  fail) echo oops >&2; exit 3 ;;',
    // exec, so the deadline kill reaches the process holding the pipes; a
    // child sleep would outlive the shell and keep the runner's close pending.
    '  sleep) exec sleep 5 ;;',
    '  big) head -c 5000 /dev/zero | tr "\\0" x ;;',
    'esac',
    '',
  ].join('\n'))
  await chmod(path, 0o755)
  return path
}

describe.skipIf(process.platform === 'win32')('gh runner', () => {
  it('delivers review JSON through stdin without interpreting shell syntax', async () => {
    const run = ghRunner({ ghCommand: await fakeGh(), timeoutMs: 5_000, maxOutputBytes: 10_000 })
    const body = JSON.stringify({ body: 'Check `$(secret)`\n检查边界' })
    await expect(run(['input'], new AbortController().signal, body)).resolves.toEqual({ exitCode: 0, stdout: body, stderr: '' })
  })

  it('runs gh with literal arguments and a scrubbed, non-interactive environment', async () => {
    vi.stubEnv('GH_TOKEN', 'secret-token')
    const run = ghRunner({ ghCommand: await fakeGh(), timeoutMs: 5_000, maxOutputBytes: 10_000 })

    await expect(run(['echo', 'a b', '--flag'], new AbortController().signal)).resolves.toEqual({
      exitCode: 0,
      stdout: 'echo|a b|--flag|\nprompt=1 token=unset pager=[]',
      stderr: '',
    })
  })

  it('returns a nonzero exit code with its stderr', async () => {
    const run = ghRunner({ ghCommand: await fakeGh(), timeoutMs: 5_000, maxOutputBytes: 10_000 })

    await expect(run(['fail'], new AbortController().signal)).resolves.toEqual({ exitCode: 3, stdout: '', stderr: 'oops' })
  })

  it('rejects when gh outlives the timeout', async () => {
    const run = ghRunner({ ghCommand: await fakeGh(), timeoutMs: 100, maxOutputBytes: 10_000 })

    const result = run(['sleep'], new AbortController().signal)

    await expect(result).rejects.toBeInstanceOf(GhTimeoutError)
    await expect(result).rejects.toThrow('gh sleep timed out after 100ms')
  })

  it('rejects with the abort reason when cancelled', async () => {
    const run = ghRunner({ ghCommand: await fakeGh(), timeoutMs: 5_000, maxOutputBytes: 10_000 })
    const controller = new AbortController()
    setTimeout(() => {
      controller.abort(new Error('stop requested'))
    }, 50)

    await expect(run(['sleep'], controller.signal)).rejects.toThrow('stop requested')
  })

  it('rejects output beyond maxOutputBytes', async () => {
    const run = ghRunner({ ghCommand: await fakeGh(), timeoutMs: 5_000, maxOutputBytes: 1_000 })

    const result = run(['big'], new AbortController().signal)

    await expect(result).rejects.toBeInstanceOf(GhOutputLimitError)
    await expect(result).rejects.toThrow('gh big output exceeds maxOutputBytes')
  })

  it('reports a missing executable apart from one that is found and cannot start', async () => {
    const missing = join(root, 'missing-gh')
    const absent = ghRunner({ ghCommand: missing, timeoutMs: 5_000, maxOutputBytes: 1_000 })(['api', 'graphql'], new AbortController().signal)
    await expect(absent).rejects.toBeInstanceOf(GhMissingError)
    await expect(absent).rejects.toThrow(`gh was not found: ${missing}`)

    // A file without the execute permission is found; the message names the cause and leaves out the arguments.
    const plain = join(root, 'plain-gh')
    await writeFile(plain, '')
    const refused = ghRunner({ ghCommand: plain, timeoutMs: 5_000, maxOutputBytes: 1_000 })(['api', 'graphql'], new AbortController().signal)
    await expect(refused).rejects.toBeInstanceOf(GhUnavailableError)
    await expect(refused).rejects.not.toBeInstanceOf(GhMissingError)
    await expect(refused).rejects.toThrow(/^gh could not start: spawn \S+plain-gh EACCES$/)
  })

  it('reports a bare name whose file on PATH lacks the execute permission as a failed start, not as missing', async () => {
    await writeFile(join(root, 'dsh-forge-github-spec-plain-gh'), '')
    vi.stubEnv('PATH', `${root}:/usr/bin:/bin`)

    const refused = ghRunner({ ghCommand: 'dsh-forge-github-spec-plain-gh', timeoutMs: 5_000, maxOutputBytes: 1_000 })(['auth', 'status'], new AbortController().signal)

    await expect(refused).rejects.not.toBeInstanceOf(GhMissingError)
    await expect(refused).rejects.toThrow('gh could not start: spawn dsh-forge-github-spec-plain-gh EACCES')
  })
})

/**
 * A stand-in for gh that appends its arguments and the request on its standard input to `requests.jsonl` and prints
 * `answer.json`. On Windows it is a batch file, which Windows starts through `cmd.exe`, as it does every `gh` that is
 * not an `.exe` file.
 */
async function answeringGh(answer: unknown): Promise<{ readonly command: string; readonly requests: () => Promise<unknown[]> }> {
  const script = join(root, 'gh.mjs')
  const log = join(root, 'requests.jsonl')
  await writeFile(join(root, 'answer.json'), JSON.stringify(answer))
  await writeFile(script, [
    'import { appendFileSync, readFileSync } from \'node:fs\'',
    'const file = name => new URL(name, import.meta.url)',
    'appendFileSync(file(\'./requests.jsonl\'), JSON.stringify({ args: process.argv.slice(2), request: JSON.parse(readFileSync(0, \'utf8\')) }) + \'\\n\')',
    'process.stdout.write(readFileSync(file(\'./answer.json\'), \'utf8\'))',
    '',
  ].join('\n'))
  const command = join(root, WINDOWS ? 'gh.cmd' : 'gh')
  if (WINDOWS) await writeFile(command, `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`)
  else await writeFile(command, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, { mode: 0o755 })
  return {
    command,
    requests: async () => (await readFile(log, 'utf8')).trim().split('\n').map((line): unknown => JSON.parse(line)),
  }
}

describe('gh runner GraphQL requests', () => {
  const signal = new AbortController().signal
  const limits = {
    maxOutputBytes: 8_388_608, maxReviewThreads: 1_000, snapshotBatchSize: 8, briefBatchSize: 50,
    maxCommits: 250, maxViewedFiles: 3_000, maxViewerItems: 50,
  }

  it('names the host in the arguments and sends the document with its variables as one line of JSON on standard input', () => {
    expect(graphqlCall('ghe.corp.example', 'query($n: Int!) {\n  viewer { login }\n}', { n: 1, text: 'a\nb' })).toEqual({
      args: ['api', 'graphql', '--hostname', 'ghe.corp.example', '--input', '-'],
      input: '{"query":"query($n: Int!) {\\n  viewer { login }\\n}","variables":{"n":1,"text":"a\\nb"}}',
    })
  })

  it('reads the viewer lists and their sizes through a gh that Windows starts through cmd.exe', async () => {
    const counts = { data: { review: { issueCount: 3 }, authored: { issueCount: 2 }, involved: { issueCount: 1 } } }
    const gh = await answeringGh(counts)
    const provider = new GitHubProvider(ghRunner({ ghCommand: gh.command, timeoutMs: 30_000, maxOutputBytes: 100_000 }), ['github.com'], limits)

    await expect(provider.countForViewer('github.com', signal))
      .resolves.toEqual(new Map([['review-requested', 3], ['authored', 2], ['involved', 1]]))
    await writeFile(join(root, 'answer.json'), JSON.stringify({ data: { viewer: { login: 'lin' }, search: { issueCount: 0, nodes: [] } } }))
    await expect(provider.listForViewer({
      host: 'github.com', filter: 'authored', state: 'open', order: 'updated', repository: null, author: null, limit: 20,
    }, signal)).resolves.toEqual({ viewer: 'lin', items: [], total: 0 })

    // Every line break of both documents arrived, and none of them in an argument.
    expect(await gh.requests()).toEqual([
      { args: graphqlArgs('github.com'), request: { query: VIEWER_COUNT_QUERY, variables: {
        review: 'is:pr is:open archived:false review-requested:@me',
        authored: 'is:pr is:open archived:false author:@me',
        involved: 'is:pr is:open archived:false involves:@me -author:@me -review-requested:@me',
      } } },
      { args: graphqlArgs('github.com'), request: { query: VIEWER_LIST_QUERY, variables: {
        q: 'is:pr is:open archived:false author:@me sort:updated-desc', first: 20,
      } } },
    ])
  }, 60_000)

  it('passes the check execa applies to the arguments of a gh that Windows starts through cmd.exe, which rejects a line break', async () => {
    await asOnWindows()
    // The stand-in is no `.exe` file, so execa prepares a `cmd.exe` command line for it and checks every argument.
    const gh = await answeringGh({ data: null })
    const run = ghRunner({ ghCommand: gh.command, timeoutMs: 30_000, maxOutputBytes: 10_000 })

    await expect(run(['api', 'graphql', '--hostname', 'github.com', '-f', `query=${VIEWER_COUNT_QUERY}`], signal))
      .rejects.toThrow('cannot contain a line break on Windows')
    const { args, input } = graphqlCall('github.com', VIEWER_COUNT_QUERY, { review: 'is:pr', authored: 'is:pr', involved: 'is:pr' })
    await expect(run(args, signal, input)).resolves.toMatchObject({ exitCode: 0 })
  }, 60_000)
})

describe('gh runner missing tool on Windows', () => {
  const signal = new AbortController().signal

  it.each([
    ['a bare name', (): string => 'dsh-forge-github-spec-absent-gh'],
    ['a path', (): string => join(root, 'absent-gh')],
  ])('reports %s that names no file as missing before any process starts', async (_, command) => {
    await asOnWindows()
    const run = ghRunner({ ghCommand: command(), timeoutMs: 30_000, maxOutputBytes: 10_000 })

    const absent = run(['auth', 'status'], signal)

    // A run that reached `cmd.exe`, or its stand-in, would resolve with an exit code.
    await expect(absent).rejects.toBeInstanceOf(GhMissingError)
    await expect(absent).rejects.toThrow(`gh was not found: ${command()}`)
  }, 60_000)

  it('looks a command up in the PATH and the working directory of the child', async () => {
    const node = basename(process.execPath)
    const bin = dirname(process.execPath)

    await expect(absentOnWindows(node, { PATH: bin }, root)).resolves.toBe(false)
    // Environment names compare without case on Windows.
    await expect(absentOnWindows(node, { Path: bin }, root)).resolves.toBe(false)
    await expect(absentOnWindows(node, { PATH: root }, root)).resolves.toBe(true)
    await expect(absentOnWindows(node, {}, root)).resolves.toBe(true)
    await expect(absentOnWindows(process.execPath, {}, root)).resolves.toBe(false)
    await expect(absentOnWindows(join(root, 'absent-gh'), { PATH: bin }, root)).resolves.toBe(true)
    // A relative path and a relative PATH entry are resolved against the child's directory, not the Host's.
    await expect(absentOnWindows(`./${node}`, {}, bin)).resolves.toBe(false)
    await expect(absentOnWindows(`./${node}`, {}, root)).resolves.toBe(true)
    await expect(absentOnWindows(node, { PATH: basename(bin) }, dirname(bin))).resolves.toBe(false)
    await expect(absentOnWindows(node, { PATH: basename(bin) }, root)).resolves.toBe(true)
  })

  it('finds a command that names its extension, with and without PATHEXT', async () => {
    await writeFile(join(root, 'gh.cmd'), '', { mode: 0o755 })

    await expect(absentOnWindows('gh.cmd', { PATH: root }, tmpdir())).resolves.toBe(false)
    await expect(absentOnWindows('gh.cmd', { PATH: root, PATHEXT: '.EXE' }, tmpdir())).resolves.toBe(false)
    await expect(absentOnWindows('gh', { PATH: root, PATHEXT: '.EXE' }, tmpdir())).resolves.toBe(true)
  })

  it.runIf(WINDOWS)('finds a command in a PATH entry wrapped in double quotes', async () => {
    await expect(absentOnWindows(basename(process.execPath), { PATH: `"${dirname(process.execPath)}"` }, root)).resolves.toBe(false)
  })
})
