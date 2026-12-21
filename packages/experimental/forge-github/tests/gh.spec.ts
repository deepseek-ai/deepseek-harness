import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SubprocessExecutableNotFoundError } from '@deepseek-ai/dsh-subprocess'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GhMissingError, GhOutputLimitError, GhTimeoutError, GhUnavailableError, ghRunner, graphqlCall } from '../src/gh.ts'
import type { ExecutableLookup } from '../src/gh.ts'
import { GitHubProvider } from '../src/provider.ts'
import { VIEWER_COUNT_QUERY, VIEWER_LIST_QUERY } from '../src/viewer.ts'
import { graphqlArgs } from './fixtures.ts'

let root = ''

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'dsh-forge-gh-'))
})

afterEach(async () => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  await rm(root, { recursive: true, force: true })
})

/** The lookup of a runner whose `ghCommand` is a path, which is started without one. */
const unused: ExecutableLookup = async (command) => { throw new Error(`unexpected lookup of ${command}`) }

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
    const run = ghRunner({ ghCommand: await fakeGh(), timeoutMs: 5_000, maxOutputBytes: 10_000 }, unused)
    const body = JSON.stringify({ body: 'Check `$(secret)`\n检查边界' })
    await expect(run(['input'], new AbortController().signal, body)).resolves.toEqual({ exitCode: 0, stdout: body, stderr: '' })
  })

  it('runs gh with literal arguments and a scrubbed, non-interactive environment', async () => {
    vi.stubEnv('GH_TOKEN', 'secret-token')
    const run = ghRunner({ ghCommand: await fakeGh(), timeoutMs: 5_000, maxOutputBytes: 10_000 }, unused)

    await expect(run(['echo', 'a b', '--flag'], new AbortController().signal)).resolves.toEqual({
      exitCode: 0,
      stdout: 'echo|a b|--flag|\nprompt=1 token=unset pager=[]',
      stderr: '',
    })
  })

  it('returns a nonzero exit code with its stderr', async () => {
    const run = ghRunner({ ghCommand: await fakeGh(), timeoutMs: 5_000, maxOutputBytes: 10_000 }, unused)

    await expect(run(['fail'], new AbortController().signal)).resolves.toEqual({ exitCode: 3, stdout: '', stderr: 'oops' })
  })

  it('rejects when gh outlives the timeout', async () => {
    const run = ghRunner({ ghCommand: await fakeGh(), timeoutMs: 100, maxOutputBytes: 10_000 }, unused)

    const result = run(['sleep'], new AbortController().signal)

    await expect(result).rejects.toBeInstanceOf(GhTimeoutError)
    await expect(result).rejects.toThrow('gh sleep timed out after 100ms')
  })

  it('rejects with the abort reason when cancelled', async () => {
    const run = ghRunner({ ghCommand: await fakeGh(), timeoutMs: 5_000, maxOutputBytes: 10_000 }, unused)
    const controller = new AbortController()
    setTimeout(() => {
      controller.abort(new Error('stop requested'))
    }, 50)

    await expect(run(['sleep'], controller.signal)).rejects.toThrow('stop requested')
  })

  it('rejects output beyond maxOutputBytes', async () => {
    const run = ghRunner({ ghCommand: await fakeGh(), timeoutMs: 5_000, maxOutputBytes: 1_000 }, unused)

    const result = run(['big'], new AbortController().signal)

    await expect(result).rejects.toBeInstanceOf(GhOutputLimitError)
    await expect(result).rejects.toThrow('gh big output exceeds maxOutputBytes')
  })

  it('reports a missing executable apart from one that is found and cannot start', async () => {
    const missing = join(root, 'missing-gh')
    const absent = ghRunner({ ghCommand: missing, timeoutMs: 5_000, maxOutputBytes: 1_000 }, unused)(['api', 'graphql'], new AbortController().signal)
    await expect(absent).rejects.toBeInstanceOf(GhMissingError)
    await expect(absent).rejects.toThrow(`gh was not found: ${missing}`)

    // A file without the execute permission is found; the message names the cause and leaves out the arguments.
    const plain = join(root, 'plain-gh')
    await writeFile(plain, '')
    const refused = ghRunner({ ghCommand: plain, timeoutMs: 5_000, maxOutputBytes: 1_000 }, unused)(['api', 'graphql'], new AbortController().signal)
    await expect(refused).rejects.toBeInstanceOf(GhUnavailableError)
    await expect(refused).rejects.not.toBeInstanceOf(GhMissingError)
    await expect(refused).rejects.toThrow(/^gh could not start: spawn \S+plain-gh EACCES$/)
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
  const command = join(root, process.platform === 'win32' ? 'gh.cmd' : 'gh')
  if (process.platform === 'win32') await writeFile(command, `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`)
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
    const provider = new GitHubProvider(ghRunner({ ghCommand: gh.command, timeoutMs: 30_000, maxOutputBytes: 100_000 }, unused), ['github.com'], limits)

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
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    // No file has this name, so execa resolves no `.exe` file and prepares a `cmd.exe` command line.
    const run = ghRunner({ ghCommand: join(root, 'absent-gh'), timeoutMs: 30_000, maxOutputBytes: 10_000 }, unused)

    await expect(run(['api', 'graphql', '--hostname', 'github.com', '-f', `query=${VIEWER_COUNT_QUERY}`], signal))
      .rejects.toThrow('cannot contain a line break on Windows')
    const { args, input } = graphqlCall('github.com', VIEWER_COUNT_QUERY, { review: 'is:pr', authored: 'is:pr', involved: 'is:pr' })
    // Past the check, the run ends as the platform decides: Windows has `cmd.exe` report the absent command, and
    // another system has no `cmd.exe` to start.
    const outcome = await run(args, signal, input).catch((error: unknown) => error)
    expect(outcome).not.toBeInstanceOf(TypeError)
  }, 60_000)
})

describe('gh runner executable lookup', () => {
  const signal = new AbortController().signal

  it('looks a bare command name up and starts the file found', async () => {
    const gh = await answeringGh({ data: { viewer: { login: 'lin' } } })
    const lookUp = vi.fn<ExecutableLookup>(async () => gh.command)
    const run = ghRunner({ ghCommand: 'gh', timeoutMs: 30_000, maxOutputBytes: 100_000 }, lookUp)
    const { args, input } = graphqlCall('github.com', 'query { viewer { login } }', {})

    await expect(run(args, signal, input)).resolves.toEqual({ exitCode: 0, stdout: '{"data":{"viewer":{"login":"lin"}}}', stderr: '' })
    expect(lookUp.mock.calls).toEqual([['gh', signal]])
  }, 60_000)

  it('reports a bare command name that names no file as missing', async () => {
    const run = ghRunner({ ghCommand: 'gh', timeoutMs: 5_000, maxOutputBytes: 1_000 },
      async (command) => { throw new SubprocessExecutableNotFoundError(`command "${command}" was not found on PATH`) })

    const absent = run(['auth', 'status'], signal)

    await expect(absent).rejects.toBeInstanceOf(GhMissingError)
    await expect(absent).rejects.toThrow('gh was not found: gh')
  })

  it('passes on a lookup that fails for another reason, such as its cancellation', async () => {
    const controller = new AbortController()
    const run = ghRunner({ ghCommand: 'gh', timeoutMs: 5_000, maxOutputBytes: 1_000 }, async (_command, lookupSignal) => {
      controller.abort(new Error('stop requested'))
      lookupSignal.throwIfAborted()
      return 'gh'
    })

    const cancelled = run(['auth', 'status'], controller.signal)

    await expect(cancelled).rejects.toThrow('stop requested')
    await expect(cancelled).rejects.not.toBeInstanceOf(GhUnavailableError)
  })

  it('starts a path as given, without a lookup', async () => {
    const gh = await answeringGh({ data: null })
    const lookUp = vi.fn<ExecutableLookup>(unused)
    const run = ghRunner({ ghCommand: gh.command, timeoutMs: 30_000, maxOutputBytes: 100_000 }, lookUp)
    const { args, input } = graphqlCall('github.com', 'query { viewer { login } }', {})

    await expect(run(args, signal, input)).resolves.toMatchObject({ exitCode: 0, stdout: '{"data":null}' })
    expect(lookUp).not.toHaveBeenCalled()
  }, 60_000)
})
