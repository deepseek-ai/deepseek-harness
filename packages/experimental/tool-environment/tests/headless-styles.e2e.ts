/**
 * The three tool-environment styles through the shipped headless profile: a scripted model reads the same relative
 * path on this machine and on a second environment, a local execution daemon in another directory, and answers from
 * both files.
 */
import { mkdir, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { resolveExampleMode, runLoaderSmoke } from '@deepseek-ai/dsh-loader-smoke'

const repo = fileURLToPath(new URL('../../../../', import.meta.url))
const overlay = fileURLToPath(new URL('./fixtures/headless-environment.patch.yml', import.meta.url))
// Source runs start the source daemon, so they test the environment package's current source without a build.
const daemon = resolveExampleMode() === 'src'
  ? { daemon: fileURLToPath(import.meta.resolve('@deepseek-ai/dsh-environment/src/daemon-entry.ts')) }
  : {}
const processTimeoutMs = 60_000
const task = 'Read answer-source.txt on host dev and on the local host, and add their values.'

/** One `--json` run event of the headless profile. */
type RunEvent =
  | { readonly type: 'tool_call'; readonly callId: string; readonly tool: string; readonly input: unknown }
  | { readonly type: 'tool_result'; readonly callId: string; readonly status: string; readonly result: string }
  | { readonly type: 'final'; readonly reason: { readonly kind: string }; readonly text: string }
  | { readonly type: 'session' | 'status' | 'text' }

const file = { file_path: 'answer-source.txt' }

describe('tool environments through the headless profile', { retry: 0 }, () => {
  it.each([
    {
      config: { style: 'switch', allowHostSwitch: true },
      calls: (dev: string) => [
        { tool: 'change_host', input: { host: 'dev' }, outcome: `Tool calls now run on "dev" (Dev machine) in ${JSON.stringify(dev)}.` },
        { tool: 'read', input: file, outcome: 'DEV' },
        { tool: 'change_host', input: { host: 'local' }, outcome: 'Tool calls now run on "local" (Local machine) in the working directory.' },
        { tool: 'read', input: file, outcome: 'LOCAL' },
      ],
    },
    {
      config: { style: 'parameter' },
      calls: () => [
        { tool: 'read', input: { ...file, host: 'dev' }, outcome: 'DEV' },
        { tool: 'read', input: file, outcome: 'LOCAL' },
      ],
    },
    {
      config: { style: 'prefix' },
      calls: () => [
        { tool: 'dev_read', input: file, outcome: 'DEV' },
        { tool: 'read', input: file, outcome: 'LOCAL' },
      ],
    },
  ])('$config.style style reads the file on each host and answers from both', async ({ config, calls }) => {
    let dev = ''
    const { stdout, stderr } = await runLoaderSmoke({
      label: `tool-environment ${config.style} style`, tempDirPrefix: 'dsh-tool-environment-headless-',
      binScript: join(repo, 'apps/cli/src/bin.ts'), sourceImport: 'tsx/esm', tsconfigPath: join(repo, 'tsconfig.json'),
      configPath: '', processTimeoutMs,
      binArgs: ['headless', '--patch', overlay, '--patch', './style.patch.json', '--json', task],
      env: { DSH_TELEMETRY_DISABLED: '1' },
      async prepare(cwd) {
        dev = join(await realpath(cwd), 'dev')
        await mkdir(dev)
        await writeFile(join(cwd, 'answer-source.txt'), 'marker: LOCAL\nvalue: 17\n')
        await writeFile(join(dev, 'answer-source.txt'), 'marker: DEV\nvalue: 25\n')
        await writeFile(join(cwd, 'style.patch.json'), JSON.stringify([
          { id: 'environment-local', config: { handle: 'dev', displayName: 'Dev machine', cwd: dev, ...daemon } },
          { insert: [{ id: 'tool-environment', name: '@deepseek-ai/dsh-tool-environment', config }] },
        ]))
      },
    })
    const events = stdout.trim().split('\n').map(line => JSON.parse(line) as RunEvent)
    const results = new Map(events.flatMap(event => event.type === 'tool_result' ? [[event.callId, event] as const] : []))
    // A read reports the marker of the file it found; a host selection reports its result text.
    const made = events.flatMap((event) => {
      if (event.type !== 'tool_call') return []
      const result = results.get(event.callId)
      return [{ tool: event.tool, input: event.input, status: result?.status, outcome: /marker: (\w+)/.exec(result?.result ?? '')?.[1] ?? result?.result }]
    })
    expect(made).toEqual(calls(dev).map(call => ({ ...call, status: 'completed' })))
    expect(events.at(-1)).toMatchObject({ type: 'final', reason: { kind: 'completed' }, text: 'DEV + LOCAL = 42' })
    expect(stderr).toBe('')
  }, processTimeoutMs + 15_000)
})
