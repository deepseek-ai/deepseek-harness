import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { WorkspaceAnalyzer } from '@deepseek-ai/dsh-typert-generator'
import { emptyWorkspace, useMemoryWorkspaces } from '../../generator/tests/type-model-workspace.ts'
import { apiProjection } from '../src/source-facts.ts'
import { apiGraph } from '../src/api-graph.ts'

vi.mock('node:fs', async (original) => {
  const { memoryFileSystem } = await import('../../generator/tests/type-model-workspace.ts')
  return memoryFileSystem(await original<typeof import('node:fs')>())
})
useMemoryWorkspaces()

it('indexes explicit type mentions in ordinary functions without retaining unrelated code or conflating names', () => {
  const root = emptyWorkspace('type-uses')
  const write = (file: string, value: string | object): void => {
    const path = join(root, file)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value))
  }
  write('tsconfig.host.json', { files: [], references: [{ path: './packages/sample' }] })
  write('packages/sample/package.json', { name: '@fixture/sample', exports: './src/index.ts' })
  write('packages/sample/tsconfig.json', { compilerOptions: { types: [], strict: true }, include: ['src'] })
  write('packages/sample/src/index.ts', `export class Agent { id = '' }
    export interface Context { registry: Registry }
    interface Registry { open(): Agent }`)
  write('packages/sample/src/business.ts', `import { Agent as Worker } from './index'
    import * as api from './index'
    export { Worker as PublicAgent }
    function ordinary(a: Worker): api.Agent {
      const b = a as Worker
      const c: [Worker, Worker] = [b, a]
      return c[0]
    }
    class Child extends Worker {}
    type Factory = typeof Worker
    type External = import('./index').Agent
    function fresh() { return new Worker() }
    function unrelated<Worker>(a: Worker): Worker { return a }
    const comment = 'Worker'
    /** Plain Worker is not a link; see {@link Worker} and {@link Worker.id}. */
    function untouched() { return comment }
  `)
  const [full] = new WorkspaceAnalyzer({ root, faces: ['host'], checkDiagnostics: false })
    .analyzeSources(apiProjection)
  const context = full?.declarations.find(d => d.name === 'Context')
  if (!context || !full) throw new Error('Missing fixture Context')
  const graph = apiGraph({ ...full, domains: { service: context.id } }, [])
  const agent = graph.declarations.find(d => d.name === 'Agent')
  const refs = graph.typeUses?.filter(u => u.target === agent?.id && u.at.file.endsWith('business.ts')) ?? []
  expect(refs.map(u => [u.kind, u.at.line])).toEqual([
    ['import', 1], ['export', 3], ['type', 4], ['type', 4], ['type', 5], ['type', 6], ['type', 6],
    ['heritage', 9], ['query', 10], ['type', 11], ['value', 12],
    ['doc', 15], ['doc', 15],
  ])
  expect(new Set(refs.map(u => `${u.at.line}:${u.at.column}`)).size).toBe(refs.length)
  expect(refs.filter(u => u.at.line === 4).map(u => u.enclosing)).toEqual(['ordinary', 'ordinary'])
  expect(refs[2]?.container).toBeUndefined()
  expect(graph.declarations.some(d => d.name === 'ordinary' || d.name === 'untouched')).toBe(false)
  expect(graph.uses).toEqual([])
  expect(graph.typeUses?.every(u => graph.files.includes(u.at.file))).toBe(true)
})
