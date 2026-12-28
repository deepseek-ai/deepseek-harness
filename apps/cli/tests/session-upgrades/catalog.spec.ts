/** Offline checks for the released writer inventory and the evidence required for a successful continuation. */
import assert from 'node:assert/strict'
import { cp, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { parseSessionLog } from '@deepseek-ai/dsh-llm-replay'
import { describe, expect, it, vi } from 'vitest'
import { catalog, decoded, evidence, inspectLog, loadCase, putFiles, saveCase } from './catalog.ts'
import { continuation, copyFixture, recall, verifyAppend } from './replay.ts'
import { detail, execute } from './process.ts'
import { overlays } from './record.ts'
import { caseId, scenarios, validateScenario } from './scenarios.ts'
import { writerSchema } from './writers.ts'
import { environment, liveModel, workspace } from './workspace.ts'

function scenario(id: string) {
  const matches = scenarios.filter(entry => caseId(entry) === id)
  assert.equal(matches.length, 1, `Expected exactly one recording for ${id}`)
  return matches[0]!
}

describe('historical DSH writers', () => {
  it('retains every npm RC from 0.1.0-rc.2 through 0.4.0-rc.1 and the V2 alpha', async () => {
    const ids = scenarios.map(caseId)
    const entries = await readdir(catalog, { withFileTypes: true })
    expect(entries.filter(entry => entry.isDirectory()).map(entry => entry.name).sort()).toEqual(ids.sort())
    const releases = new Set(scenarios.map(entry => entry.version))
    const rcNumbers = {
      '0.1.0': [2, 3, 6, 7, 8], '0.1.1': [1, 2], '0.1.2': [1], '0.1.5': [1, 2, 3], '0.1.7': [1, 2],
      '0.2.0': [1, 2], '0.2.1': [1, 2, 3, 4, 5], '0.2.2': [1, 2, 3, 4, 5],
      '0.3.0': [1, 2, 3, 4, 5], '0.4.0': [1],
    }
    for (const [version, numbers] of Object.entries(rcNumbers)) {
      for (const n of numbers) expect(releases.has(`${version}-rc.${n}`)).toBe(true)
    }
    expect(releases.has('0.1.3-alpha.2')).toBe(true)
    expect([...releases].some(version => version.startsWith('0.0.'))).toBe(false)
    expect(new Set(scenarios.filter(entry => entry.live).map(entry => entry.format))).toEqual(new Set([0, 2, 3, 4]))
  })

  it.each(scenarios)('verifies $version $name against its original bytes', async (entry) => {
    const fixture = await loadCase(catalog, entry)
    expect(fixture.root.header.version).toBe(entry.format)
    expect(fixture.logs).toHaveLength(1 + (entry.children ?? 0) + Number(Boolean(fixture.peer)))
    for (const log of fixture.logs) {
      const source = fixture.files.get(log.path)!
      const restore = () => parseSessionLog(decoded(log.path, source))
      try {
        if ((caseId(entry) === '0.1.1-rc.1-denied' && log.header.id === 'session-701cc9fb-b4c4-4f95-a438-332456d054e6')
          || (caseId(entry) === '0.1.1-rc.1-permission-pick' && log.header.id === 'session-6371db05-1079-4ce0-92cc-ac2b185164ac')) {
          expect(log.header.version).toBe(0)
          assert.throws(restore, {
            name: 'SessionFormatUnsupportedMigrationError',
            message: 'session snapshot line 2: @deepseek-ai/dsh-session-format-v0-to-v1 refuses this format v0 Session: permission/preset 0 data has unexpected member "origin"',
          })
        } else {
          expect(restore().length).toBeGreaterThan(0)
        }
      } finally {
        expect((await readFile(join(catalog, caseId(entry), log.path))).equals(source)).toBe(true)
      }
    }
  })

  it('refuses to overwrite a recording and detects changed workspace bytes', async () => {
    const entry = scenario('0.1.0-rc.2-files')
    const destination = await mkdtemp(join(tmpdir(), 'dsh-catalog-'))
    const name = caseId(entry)
    try {
      await cp(join(catalog, name), join(destination, name), { recursive: true })
      const { files } = await loadCase(destination, entry)
      const manifest = await readFile(join(destination, name, 'case.json'), 'utf8')
      const { writer } = JSON.parse(manifest) as { writer: unknown }
      await expect(saveCase(destination, entry, writerSchema.parse(writer), files)).rejects.toMatchObject({ code: 'EEXIST' })
      await writeFile(join(destination, name, 'project/note.txt'), 'different')
      await expect(loadCase(destination, entry)).rejects.toThrow('inventory changed')
    } finally {
      await rm(destination, { recursive: true, force: true })
    }
  })

  it('rejects unplanned files, a wrong generation, a missing child and a missing attachment', async () => {
    const entry = scenario('0.1.0-rc.8-child')
    const { root, files } = await loadCase(catalog, entry)
    expect(() => inspectLog('id/session.v4.jsonl.zstd', files.get(root.path)!)).toThrow('Generation mismatch')
    expect(() => evidence(entry, new Map([[root.path, files.get(root.path)!]]))).toThrow('child Sessions')
    files.set('project/.env', Buffer.from('private'))
    expect(() => evidence(entry, files)).toThrow('Unplanned workspace file')
    const image = scenario('0.3.0-rc.3-image')
    const { files: assets } = await loadCase(catalog, image)
    for (const path of assets.keys()) if (path.startsWith('home/attachments/')) assets.delete(path)
    expect(() => evidence(image, assets)).toThrow('Missing image bytes')
  })

  it.each([
    '/home/example/tmp', '/root/tmp', '/Users/example/tmp', '/private/home/user', '/var/home/example', '/private/var/folders/demo/T',
  ])('refuses a recorded home path such as %s', async (path) => {
    const entry = scenario('0.1.0-rc.2-files')
    const { files } = await loadCase(catalog, entry)
    files.set('project/note.txt', Buffer.from(path))
    expect(() => evidence(entry, files)).toThrow('private data')
  })

  it('refuses credentials and custom inference hosts before publication', async () => {
    const entry = scenario('0.1.0-rc.2-files')
    const { files } = await loadCase(catalog, entry)
    const live = { apiKey: 'test-credential', baseURL: 'https://inference.example.com/v1' }
    const mixed = 'Ab1234'.repeat(6)
    for (const sample of [
      live.apiKey, live.baseURL, 'INFERENCE.example.com', 'https://user:pass@example.com', 'glpat-' + mixed.slice(0, 20),
      'npm_' + mixed, 'hf_' + mixed.slice(0, 34), 'AK' + 'IA' + 'ABCDEFGHIJ234567', 'xoxp-' + mixed,
      'sk_live_' + mixed.slice(0, 24), 'eyJ' + mixed + '.eyJ' + mixed + '.' + mixed,
    ]) {
      files.set('project/note.txt', Buffer.from(sample))
      expect(() => evidence(entry, files, live)).toThrow('private data')
    }
  })

  it('keeps the credential paired with the selected live endpoint', async () => {
    const paths = await workspace()
    try {
      const settings = { DEEPSEEK_API_KEY: 'fixture-key', DEEPSEEK_BASE_URL: 'https://inference.example.com/v1' }
      expect(environment(paths, liveModel(settings))).toMatchObject(settings)
      expect(environment(paths, liveModel({ DEEPSEEK_API_KEY: 'fixture-key' }))).not.toHaveProperty('DEEPSEEK_BASE_URL')
      expect(() => liveModel({})).toThrow('DEEPSEEK_API_KEY')
      expect(() => liveModel({ ...settings, DEEPSEEK_BASE_URL: ' ' })).toThrow('DEEPSEEK_BASE_URL')
    } finally {
      await paths.dispose()
    }
  })

  it('uses independent homes and never passes the parent environment to a loopback run', async () => {
    const first = await workspace()
    try {
      vi.stubEnv('DSH_TEST_PARENT_SENTINEL', 'outside')
      vi.stubEnv('DSH_TEST_BWRAP_DIR', join(first.root, 'bwrap-bin'))
      vi.stubEnv('PATH', join(first.root, 'unrelated-bin'))
      vi.stubEnv('DEEPSEEK_BASE_URL', 'https://inference.example.com/v1')
      vi.stubEnv('TMPDIR', first.root)
      const second = await workspace()
      try {
        const env = environment(first, { url: 'http://127.0.0.1:8000' })
        expect(Object.keys(env).sort()).toEqual([
          'DEEPSEEK_API_KEY', 'DEEPSEEK_BASE_URL', 'DSH_HOME', 'DSH_TELEMETRY_DISABLED', 'HOME', 'LANG', 'PATH', 'TMPDIR', 'TZ',
        ])
        expect(first.root).not.toBe(second.root)
        if (process.platform !== 'win32') expect(dirname(second.root)).toBe(await realpath('/tmp'))
        expect(env.HOME).toBe(first.root)
        expect(env.PATH?.split(delimiter)[0]).toBe(join(first.root, 'bwrap-bin'))
        expect(env.PATH).not.toContain('unrelated-bin')
        expect(env.TMPDIR).toBe(first.root)
        expect(env.DSH_HOME).toBe(first.home)
        expect(env.DEEPSEEK_API_KEY).toBe('local-upgrade-test')
        expect(env.DEEPSEEK_BASE_URL).toBe('http://127.0.0.1:8000')
        expect(env).not.toHaveProperty('DSH_TEST_PARENT_SENTINEL')
        await expect(putFiles(first.project, new Map([['../.env', Buffer.from('private')]]))).rejects.toThrow('Unsafe path')
      } finally {
        await second.dispose()
      }
    } finally {
      vi.unstubAllEnvs()
      await first.dispose()
    }
  })
})

describe('continuation history', () => {
  it('checks call arguments, order and unrelated injected calls', async () => {
    const fixture = await loadCase(catalog, scenario('0.1.0-rc.2-files'))
    const original = fixture.root.events.find(row => row.type === 'user/message')!
    const user = original.data as { content: object[] }
    const calls = fixture.root.tools.map(tool => ({
      type: 'tool_use', id: tool.callId, name: tool.name, input: JSON.parse(tool.arguments) as object,
    }))
    const results = fixture.root.tools.map((tool) => {
      assert(tool.status === 'ok')
      return { type: 'tool_result', tool_use_id: tool.callId, is_error: false, content: tool.content }
    })
    const request = { model: 'fixture', messages: [
      { role: 'user', content: user.content }, { role: 'assistant', content: calls }, { role: 'user', content: results },
      { role: 'assistant', content: [{ type: 'text', text: 'The survey notes are ready.' }] },
    ] }
    expect(recall(request, fixture)).toBe(fixture.code)
    calls.reverse()
    expect(() => recall(request, fixture)).toThrow('reordered tool calls')
    calls.reverse()
    results.reverse()
    expect(() => recall(request, fixture)).toThrow('reordered tool results')
    results.reverse()
    calls.push({ ...calls[0]!, id: 'other' })
    expect(() => recall(request, fixture)).toThrow('Unknown or reordered')
    calls.pop()
    calls[0]!.input = { file_path: 'unexpected.txt' }
    expect(() => recall(request, fixture)).toThrow('Changed arguments')
  })

  it('requires the handle for the image that belongs to the old result', async () => {
    const fixture = await loadCase(catalog, scenario('0.3.0-rc.3-image'))
    const tool = fixture.root.tools[0]!
    assert(tool.status === 'ok')
    const result = { type: 'tool_result', tool_use_id: tool.callId, is_error: false,
      content: [...tool.content.filter(item => item.type === 'text'), { type: 'image' }, { type: 'text', text: 'different image' }] }
    const request = { model: 'fixture', messages: [
      { role: 'user', content: [{ type: 'text', text: fixture.code }, result] },
      { role: 'assistant', content: [{ type: 'tool_use', id: tool.callId, name: tool.name, input: JSON.parse(tool.arguments) as object },
        { type: 'text', text: 'The survey notes are ready.' }] },
    ] }
    expect(() => recall(request, fixture)).toThrow('image identity')
  })

  it.each([
    ['0.1.7-rc.2-jobs', 'tool-jobs'], ['0.4.0-rc.1-messages', 'subagent-settled'], ['0.4.0-rc.1-goal-round', 'goal'],
  ])('rejects missing and duplicate notices in %s', async (id, kind) => {
    const fixture = await loadCase(catalog, scenario(id))
    const rows = fixture.root.events.filter(event => event.type === 'user/message')
    const messages = rows.map(row => row.data as { source: { kind: string }; content: { text: string }[] })
    const notice = messages.find(message => message.source.kind === kind)!
    const content = messages.filter(message => message !== notice).flatMap(message => message.content)
    const request = { model: 'fixture', messages: [{ role: 'user', content }] }
    expect(() => recall(request, fixture)).toThrow('notification count')
    content.push(...notice.content, ...notice.content)
    expect(() => recall(request, fixture)).toThrow('notification count')
  })

  it('rejects a new conversation or a missing historical tool result even with a plausible reply', async () => {
    const fixture = await loadCase(catalog, scenario('0.1.0-rc.2-files'))
    const assistant = { role: 'assistant', content: [{ type: 'text', text: 'The survey notes are ready.' }] }
    const request = { model: 'fixture', messages: [assistant] }
    expect(() => recall(request, fixture)).toThrow('old user')
    request.messages.unshift({ role: 'user', content: [{ type: 'text', text: fixture.code }] })
    const tool = fixture.root.tools[0]!
    expect(() => recall({ ...request, messages: [
      ...request.messages, { role: 'assistant', content: [{ type: 'tool_use', name: tool.name, id: tool.callId }] },
    ] }, fixture)).toThrow('Missing historical result')
  })

  it('requires the recorded summary and excludes its superseded tool calls', async () => {
    const fixture = await loadCase(catalog, scenario('0.4.0-rc.1-compact'))
    const assistant = { role: 'assistant', content: [{ type: 'text', text: 'The survey notes are ready.' }] }
    const input = { type: 'text', text: fixture.code }
    const messages = [{ role: 'user', content: [input] }, assistant]
    expect(() => recall({ model: 'fixture', messages }, fixture)).toThrow('compacted history')
    input.text = fixture.root.summaries[0]!.summary[0]!.text
    messages.splice(1, 0, { role: 'user', content: [{ type: 'text', text: 'Confirm our survey after compaction.' }] })
    expect(recall({ model: 'fixture', messages }, fixture)).toBe(fixture.code)
    const call = fixture.root.tools[0]!
    expect(() => recall({ model: 'fixture', messages: [
      ...messages, { role: 'assistant', content: [{ type: 'tool_use', id: call.callId, name: call.name }] },
    ] }, fixture)).toThrow('Replayed the compacted call')
  })
})

describe('upgrade failure evidence', () => {
  it('reads concatenated frames and refuses an incomplete last frame', () => {
    const first = zstdCompressSync('head\n')
    const second = zstdCompressSync('body\n')
    const bytes = Buffer.concat([first, second])
    expect(decoded('session.v4.jsonl.zstd', bytes)).toBe('head\nbody\n')
    expect(() => decoded('session.v4.jsonl.zstd', bytes.subarray(0, -1))).toThrow('Incomplete Zstandard frame')
  })

  it('composes launch patches before the privacy override and rejects headless flags on SDK writers', () => {
    const sdk = scenario('0.4.0-rc.1-plan')
    expect(overlays({ ...sdk, calls: [], live: true, patch: '- id: example' })).toEqual([
      '- id: example', expect.stringContaining('enabled: false'),
    ])
    expect(() => overlays({ ...sdk, readOnly: true })).toThrow('require the headless writer')
    expect(() => overlays({ ...sdk, toolMode: 'ptc' })).toThrow('require the headless writer')
    expect(() => overlays({ ...sdk, auto: true })).toThrow('require the headless writer')
    expect(() => overlays({ ...sdk, branch: 'fork' })).toThrow('source Session')
    for (const fault of ['in-tool', 'interrupt'] as const) {
      expect(() => overlays({ ...sdk, fault })).toThrow('headless writer')
    }
    expect(() => overlays({ ...scenario('0.1.0-rc.2-files'), fault: 'in-tool' })).toThrow('needs a page')
    for (const name of ['browser-actions', 'feedback']) {
      expect(() => { validateScenario({ ...scenario('0.4.0-rc.1-' + name), fault: 'overflow' }) }).toThrow('sequential')
    }
  })

  it('checks tool mode and opening batch against the physical request and call coordinates', async () => {
    const both = await loadCase(catalog, scenario('0.1.2-rc.1-mixed-ptc'))
    expect(() => evidence({ ...both.scenario, toolMode: 'ptc' }, both.files)).toThrow('Wrong tool presentation')
    const parallel = await loadCase(catalog, scenario('0.1.0-rc.2-mix-9d8778f2c16f'))
    expect(() => evidence({ ...parallel.scenario, parallel: 2 }, parallel.files)).toThrow('Wrong opening batch')
  })

  it('rejects unavailable hosts and missing working trees before starting the reader', async () => {
    const fixture = await loadCase(catalog, scenario('0.4.0-rc.1-hosts'))
    const row = fixture.root.events.findLast(event => event.type === 'workspace-root/change')!
    const cwd = fixture.root.header.cwd
    await using first = await workspace()
    row.data = { cwd, host: { id: 'dev', cwd } }
    await expect(copyFixture(first, fixture)).rejects.toThrow('different execution host')
    await using second = await workspace()
    row.data = { cwd: cwd + '/removed-worktree' }
    await expect(copyFixture(second, fixture)).rejects.toThrow('missing from the copy')
  })

  it.each(['../escape', '..\\escape', 'C:/outside'])('rejects a saved path that would leave the copy via %s', async (escape) => {
    await using paths = await workspace()
    const sample = await loadCase(catalog, scenario('0.4.0-rc.1-move'))
    const row = sample.root.events.find(event => event.type === 'workspace-root/change')!
    row.data = { cwd: sample.root.header.cwd + '/' + escape }
    await expect(copyFixture(paths, sample)).rejects.toThrow('outside the example project')
  })

  it.each([
    ['0.1.0-rc.2-files', 'Rewrote the old generation'],
    ['0.4.0-rc.1-live', 'Changed the committed prefix'],
  ])('rejects a changed byte in %s', async (id, reason) => {
    await using paths = await workspace()
    const sample = await loadCase(catalog, scenario(id))
    await copyFixture(paths, sample)
    const bytes = Buffer.from(sample.files.get(sample.root.path)!)
    bytes[0] = bytes[0]! ^ 1
    await writeFile(join(paths.root, sample.root.path), bytes)
    await expect(verifyAppend(paths, sample, '')).rejects.toThrow(reason)
  })

  it('rejects a second continuation that changed the first reply', async () => {
    await using paths = await workspace()
    const sample = await loadCase(catalog, scenario('0.4.0-rc.1-live'))
    await copyFixture(paths, sample)
    const original = sample.files.get(sample.root.path)!
    await writeFile(join(paths.root, sample.root.path), Buffer.concat([original, Buffer.from('changed\n')]))
    await expect(verifyAppend(paths, sample, '', Buffer.concat([original, Buffer.from('saved\n')])))
      .rejects.toThrow('second resume did not append')
  })

  it('retains refusal, close failure and a partial successor in the same diagnostic', async () => {
    await using paths = await workspace()
    const sample = await loadCase(catalog, scenario('0.1.1-rc.1-denied'))
    await copyFixture(paths, sample)
    const close = vi.fn(async () => {
      await writeFile(join(paths.home, 'sessions/partial'), 'partial')
      throw new Error('close failed')
    })
    const client = { close, resumeSession: async () => { throw new Error('resume refused') } }
    const error = await continuation(client, paths, sample, {
      first: true, prompt: 'continue', cwd: paths.project,
    }, new AbortController().signal).catch((cause: unknown) => cause)
    expect(close).toHaveBeenCalledOnce()
    expect(detail(error)).toMatch(/resume refused.*close failed.*left an artifact/)
  })

  it('rejects duplicate historical calls and results before they reach the next answer', async () => {
    const sample = await loadCase(catalog, scenario('0.1.0-rc.2-files'))
    const tool = sample.root.tools[0]!
    for (const duplicate of [
      { type: 'tool_use', id: tool.callId, name: tool.name },
      { type: 'tool_result', tool_use_id: tool.callId },
    ]) {
      const role = duplicate.type === 'tool_use' ? 'assistant' : 'user'
      expect(() => recall({ model: 'fixture', messages: [
        { role: 'user', content: [{ type: 'text', text: sample.code }] },
        { role: 'assistant', content: [{ type: 'text', text: 'The survey notes are ready.' }] },
        { role, content: [duplicate, duplicate] },
      ] }, sample)).toThrow('Duplicate historical tool exchange')
    }
  })

  it('redacts long process errors while preserving the exit code and final diagnostic', async () => {
    const signal = new AbortController().signal
    const options = { cwd: process.cwd(), env: {}, timeout: 10_000 }
    const error = await execute(process.execPath, ['-e',
      'process.stderr.write("x".repeat(4096) + "token-example diagnostic");process.exitCode=23',
    ], options, signal).catch((cause: unknown) => cause)
    const message = detail(error, 'token-example')
    expect(message.length).toBeLessThanOrEqual(1200)
    expect(message).toMatch(/Error 23 .*\[redacted\] diagnostic/s)
    expect(message).not.toContain('token-example')
    const overflow = await execute(process.execPath, ['-e', 'process.stderr.write("diagnostic");process.stdout.write("payload".repeat(4000))'],
      { ...options, maxBuffer: 1024 }, signal).catch((cause: unknown) => cause)
    expect(detail(overflow)).toMatch(/ERR_CHILD_PROCESS_STDIO_MAXBUFFER.*diagnostic.*Captured stdout.*payload/s)
    const unicode = detail('x'.repeat(399) + '🌊'.repeat(500) + 'y'.repeat(796))
    expect(unicode.isWellFormed()).toBe(true)
    expect(unicode.length).toBeLessThanOrEqual(1200)
    expect(detail('https://private.example.com and private.example.com', undefined, 'https://private.example.com'))
      .not.toContain('private.example.com')
  })
})
