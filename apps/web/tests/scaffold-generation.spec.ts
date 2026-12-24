import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseSessionLog, prepareSessionSnapshotFixtureForComparison } from '@deepseek-ai/dsh-llm-replay'
import {
  assertFixtureInventory,
  normalizeWebSessionVolatiles,
  parseSeedFixture,
  recordedSessionFixturePath,
  resolveWebSidecar,
  selectedSessionFixture,
} from './scaffold.ts'
import { REPO_ROOT } from './support.ts'

const roots: string[] = []

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

describe('Web seed stream timing', () => {
  it.each([2, 3])('preserves embedded timestamps from format v%i and its current projection', async (version) => {
    const fixture = await readFile(new URL(`../../../snapshots/session/skill-load/session.v${version}.jsonl`, import.meta.url), 'utf8')
    const current = prepareSessionSnapshotFixtureForComparison(fixture)
    const expected = parseSessionLog(current)

    expect(parseSeedFixture(fixture).events).toEqual(expected)
    expect(parseSeedFixture(current).events).toEqual(expected)
  })

  it.each(['session.jsonl', 'session.v1.jsonl'])('reconstructs positive stream intervals from %s', async (filename) => {
    const fixture = await readFile(new URL(`../../../snapshots/session/text-turn/${filename}`, import.meta.url), 'utf8')
    const messages = parseSeedFixture(fixture).events.filter(event => event.type === 'assistant/message')
    expect(messages).toHaveLength(1)
    const stream = messages[0]!.data.stream
    expect(stream.length).toBeGreaterThan(1)

    let previousEnd = -1
    for (const record of stream) {
      const start = 'time' in record ? record.time : record.time0
      expect(start).toBeGreaterThan(previousEnd)
      previousEnd = 'time' in record ? record.time : record.time0 + record.dt.reduce((total, delta) => total + delta, 0)
    }
    expect(previousEnd).toBeGreaterThan(0)
  })
})

describe('Web snapshot generation filenames', () => {
  it('selects the highest parent and child generations without counting retained inputs twice', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-web-fixture-generations-'))
    roots.push(root)
    for (const [name, version] of [
      ['session.jsonl', 0],
      ['session.v2.jsonl', 2],
      ['session.1.jsonl', 0],
      ['session.1.v1.jsonl', 1],
    ] as const) {
      await writeFile(join(root, name), `${JSON.stringify({
        type: 'session', version, id: '{{session:1}}', createdAt: 0, delegationDepth: 0,
      })}\n`)
    }

    await expect(selectedSessionFixture(join(root, 'session.jsonl')))
      .resolves.toBe(join(root, 'session.v2.jsonl'))
    await expect(selectedSessionFixture(join(root, 'session.1.jsonl')))
      .resolves.toBe(join(root, 'session.1.v1.jsonl'))
    await expect(selectedSessionFixture(join(root, 'replay.override.json')))
      .resolves.toBe(join(root, 'replay.override.json'))
  })

  it('leaves an absent override-only parent fixture unresolved', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-web-fixture-generations-'))
    roots.push(root)

    await expect(selectedSessionFixture(join(root, 'session.jsonl'), true))
      .resolves.toBe(join(root, 'session.jsonl'))
    await expect(selectedSessionFixture(join(root, 'session.jsonl')))
      .rejects.toThrow('missing parent session fixture')
  })

  it('records beside an older generation and preserves the parent or child role', () => {
    const fixtures = join('/', 'fixtures')
    expect(recordedSessionFixturePath(join(fixtures, 'session.jsonl'), 1))
      .toBe(join(fixtures, 'session.v1.jsonl'))
    expect(recordedSessionFixturePath(join(fixtures, 'session.2.jsonl'), 3))
      .toBe(join(fixtures, 'session.2.v3.jsonl'))
    expect(recordedSessionFixturePath(join(fixtures, 'session.v1.jsonl'), 1))
      .toBe(join(fixtures, 'session.v1.jsonl'))
    expect(() => recordedSessionFixturePath(join(fixtures, 'notes.jsonl'), 1))
      .toThrow('invalid Session fixture path')
  })

  it('treats retained generations as one exact inventory role', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-web-fixture-inventory-'))
    roots.push(root)
    await writeFile(join(root, 'session.jsonl'), `${JSON.stringify({
      type: 'session', version: 0, id: '{{session:1}}', createdAt: 0, delegationDepth: 0,
    })}\n`)
    await writeFile(join(root, 'session.v1.jsonl'), `${JSON.stringify({
      type: 'session', version: 1, id: '{{session:1}}', createdAt: 0, delegationDepth: 0,
    })}\n`)
    await writeFile(join(root, 'ui.expected.md'), 'stable\n')

    await expect(assertFixtureInventory(root, ['session.jsonl', 'ui.expected.md']))
      .resolves.toBeUndefined()
  })
})

describe('Web snapshot working directories', () => {
  it.each([
    ['/workspace', '/workspace/recipient', '/workspace-other/result.txt'],
    ['C:\\workspace', 'C:\\workspace\\recipient', 'C:\\workspace-other\\result.txt'],
  ])('preserves recipient subdirectories below %s', (workspace, recipient, sibling) => {
    const log = `${JSON.stringify({ type: 'session', cwd: recipient })}\n`
      + `${JSON.stringify({ path: recipient, unrelated: sibling })}\n`
    const relative = recipient.slice(workspace.length)

    expect(normalizeWebSessionVolatiles(log, workspace, 'workspace')).toBe(
      `${JSON.stringify({ type: 'session', cwd: `{{cwd}}${relative}` })}\n`
      + `${JSON.stringify({ path: `{{cwd}}${relative}`, unrelated: sibling })}\n`,
    )
  })

  it.each([undefined, ''])('rejects workspace mode with cwd %j', (workspace) => {
    const log = `${JSON.stringify({ type: 'session', cwd: '/workspace/recipient' })}\n`
    expect(() => normalizeWebSessionVolatiles(log, workspace, 'workspace'))
      .toThrow('workspace cwd normalization requires a non-empty workspaceCwd')
  })

  it('uses the Session directory by default without requiring a workspace', () => {
    const log = `${JSON.stringify({ type: 'session', cwd: '/workspace/recipient' })}\n`
    expect(normalizeWebSessionVolatiles(log)).toBe(
      `${JSON.stringify({ type: 'session', cwd: '{{cwd}}' })}\n`,
    )
  })
})

describe('Web sidecar resolution', () => {
  it('resolves owned, same-suite, and cross-suite sidecar sources', () => {
    const fixtureDir = join(REPO_ROOT, 'snapshots/web/connector-recommendations')
    expect(resolveWebSidecar(fixtureDir, undefined, 'system-prompt.expected.md')).toEqual({
      path: join(fixtureDir, 'system-prompt.expected.md'),
      owned: true,
    })
    expect(resolveWebSidecar(fixtureDir, 'fresh-round-trip', 'system-prompt.expected.md')).toEqual({
      path: join(REPO_ROOT, 'snapshots/web/fresh-round-trip/system-prompt.expected.md'),
      owned: false,
    })
    expect(resolveWebSidecar(fixtureDir, 'session/ptc-turn-scoped', 'tool-schemas.expected.json')).toEqual({
      path: join(REPO_ROOT, 'snapshots/session/ptc-turn-scoped/tool-schemas.expected.json'),
      owned: false,
    })
  })
})
