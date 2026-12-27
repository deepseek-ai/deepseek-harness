/** Offline checks for the released writer inventory and the evidence required for a successful continuation. */
import { cp, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { catalog, evidence, inspectLog, loadCase, putFiles, saveCase } from './catalog.ts'
import { recall } from './replay.ts'
import { caseId, scenarios } from './scenarios.ts'
import { writerSchema } from './writers.ts'
import { environment, liveModel, workspace } from './workspace.ts'

function scenario(name: string) {
  const item = scenarios.find(entry => entry.name === name)
  if (!item) throw new Error(`Missing recording for ${name}`)
  return item
}

describe('historical DSH writers', () => {
  it('covers each published RC from the first npm 0.1.0 release and the V2 alpha', async () => {
    const ids = scenarios.map(caseId)
    expect((await readdir(catalog)).sort()).toEqual(ids.sort())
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
    expect(fixture.logs).toHaveLength(1 + (entry.children ?? 0))
  })

  it('refuses to overwrite a recording and detects changed workspace bytes', async () => {
    const entry = scenario('files')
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
    const entry = scenario('child')
    const { root, files } = await loadCase(catalog, entry)
    expect(() => inspectLog('id/session.v4.jsonl.zstd', files.get(root.path)!)).toThrow('Generation mismatch')
    expect(() => evidence(entry, new Map([[root.path, files.get(root.path)!]]))).toThrow('child Sessions')
    files.set('project/.env', Buffer.from('private'))
    expect(() => evidence(entry, files)).toThrow('Unplanned workspace file')
    const image = scenario('image')
    const { files: assets } = await loadCase(catalog, image)
    for (const path of assets.keys()) if (path.startsWith('home/attachments/')) assets.delete(path)
    expect(() => evidence(image, assets)).toThrow('Missing image bytes')
  })

  it.each(['/home/example/tmp', '/root/tmp', '/Users/example/tmp'])('refuses a recorded home path such as %s', async (path) => {
    const entry = scenario('files')
    const { files } = await loadCase(catalog, entry)
    files.set('project/note.txt', Buffer.from(path))
    expect(() => evidence(entry, files)).toThrow('private data')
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
      vi.stubEnv('DEEPSEEK_BASE_URL', 'https://inference.example.com/v1')
      vi.stubEnv('TMPDIR', first.root)
      const second = await workspace()
      try {
        const env = environment(first, { url: 'http://127.0.0.1:8000' })
        expect(first.root).not.toBe(second.root)
        if (process.platform !== 'win32') expect(dirname(second.root)).toBe(await realpath('/tmp'))
        expect(env.HOME).toBe(first.root)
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
  it('rejects a new conversation or a missing historical tool result even with a plausible reply', async () => {
    const fixture = await loadCase(catalog, scenario('files'))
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
    const fixture = await loadCase(catalog, scenario('compact'))
    const assistant = { role: 'assistant', content: [{ type: 'text', text: 'The survey notes are ready.' }] }
    const input = { type: 'text', text: fixture.code }
    const messages = [{ role: 'user', content: [input] }, assistant]
    expect(() => recall({ model: 'fixture', messages }, fixture)).toThrow('compacted history')
    input.text = fixture.root.summaries[0]!.summary[0]!.text
    expect(recall({ model: 'fixture', messages }, fixture)).toBe(fixture.code)
    const call = fixture.root.tools[0]!
    expect(() => recall({ model: 'fixture', messages: [
      ...messages, { role: 'assistant', content: [{ type: 'tool_use', id: call.callId, name: call.name }] },
    ] }, fixture)).toThrow('Replayed the compacted call')
  })
})
