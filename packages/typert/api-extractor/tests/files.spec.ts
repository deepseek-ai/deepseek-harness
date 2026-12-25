import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { SourceFacts } from '../src/source-evidence.ts'
import { API_EVIDENCE_VERSION, PreviewSnapshot } from '../src/files.ts'

vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>()
  return { ...fs, readFileSync: vi.fn(fs.readFileSync), writeFileSync: vi.fn(fs.writeFileSync) }
})

const face = (name: SourceFacts['face']): SourceFacts => ({ face: name, files: [], declarations: [], uses: [] })
const unavailable = { unavailable: 'No recipe' }
const snapshot = (commit = 'abc', dirty = false): PreviewSnapshot =>
  new PreviewSnapshot({ commit, dirty, evidence: { faces: [face('host'), face('client')], remote: [] }, assembly: unavailable })

function output(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-evidence-preview-'))
  onTestFinished(() => { rmSync(dir, { recursive: true, force: true }) })
  return dir
}

it('writes source faces and an explicitly unavailable assembly under a content-addressed manifest written last', () => {
  const dir = output()
  snapshot('a'.repeat(40)).writeTo(dir)
  const read = (name: string): string => readFileSync(join(dir, name), 'utf8')
  const { schemaVersion, faces, compositions, source } = JSON.parse(read('manifest.json')) as {
    schemaVersion: number
    faces: Record<string, { file: string; hash: string }>
    compositions: { file: string; hash: string }
    source: { commit: string; dirty: boolean }
  }
  expect(schemaVersion).toBe(API_EVIDENCE_VERSION)
  expect(source).toEqual({ commit: 'a'.repeat(40), dirty: false })
  for (const entry of [...Object.values(faces), compositions]) {
    expect(entry.hash).toBe(`sha256:${createHash('sha256').update(read(entry.file)).digest('hex')}`)
  }
  const client: unknown = JSON.parse(read('client.json'))
  const recipe: unknown = JSON.parse(read('compositions.json'))
  expect(client).toEqual({ ...face('client'), remote: [] })
  expect(recipe).toEqual(unavailable)
  const written = vi.mocked(writeFileSync).mock.calls.map(([path]) => String(path)).filter(path => path.startsWith(dir))
  expect(written).toEqual(['host.json', 'client.json', 'compositions.json', 'manifest.json'].map(name => join(dir, name)))
})

it.each([false, true])('records the checkout working-tree state in the manifest (dirty: %s)', (dirty) => {
  const dir = output(), commit = 'b'.repeat(40)
  snapshot(commit, dirty).writeTo(dir)
  const manifest: unknown = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'))
  expect(manifest).toMatchObject({ source: { commit, dirty } })
})

it.each([
  { missing: 'host', present: 'client' },
  { missing: 'client', present: 'host' },
] as const)('rejects evidence without the $missing compiler face when constructed', ({ present }) => {
  expect(() => new PreviewSnapshot({ commit: 'abc', dirty: false, evidence: { faces: [face(present)], remote: [] }, assembly: unavailable }))
    .toThrow(/both.*faces/)
})

it('does not write a manifest when a payload write fails', async () => {
  const { writeFileSync: real } = await vi.importActual<typeof import('node:fs')>('node:fs')
  const dir = output()
  onTestFinished(() => { vi.mocked(writeFileSync).mockReset() })
  vi.mocked(writeFileSync).mockImplementation((path, data, options) => {
    if (String(path).endsWith('compositions.json')) throw new Error('No space left on device')
    real(path, data, options)
  })
  expect(() => { snapshot().writeTo(dir) }).toThrow('No space left on device')
  expect(readdirSync(dir).sort()).toEqual(['client.json', 'host.json'])
})

it('writes nothing into an occupied output directory', () => {
  const dir = output()
  writeFileSync(join(dir, 'stale.json'), '{}\n')
  expect(() => { snapshot().writeTo(dir) }).toThrow(/not empty/)
  expect(readdirSync(dir)).toEqual(['stale.json'])
})

it('changes the generator version when a nested source such as a declared API surface changes', async () => {
  const { readFileSync: real } = await vi.importActual<typeof import('node:fs')>('node:fs')
  const version = (): string => {
    const dir = output()
    snapshot().writeTo(dir)
    return (JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as { generator: { version: string } }).generator.version
  }
  const before = version()
  onTestFinished(() => { vi.mocked(readFileSync).mockReset() })
  vi.mocked(readFileSync).mockImplementation((path, options) => /api-export[\\/]host\.ts$/.test(String(path)) ? '' : real(path, options))
  expect(version()).not.toBe(before)
})
