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

it('closes Client signatures over imported workspace types, not Host-only augmentations or dependency bodies', () => {
  const root = emptyWorkspace('imported-types')
  function write(file: string, data: string | object) {
    const path = join(root, file)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, typeof data === 'string' ? data : JSON.stringify(data))
  }
  for (const [face, pkg] of [['host', 'shared'], ['client', 'consumer']] as const) {
    write(`tsconfig.${face}.json`, { compilerOptions: { module: 'ESNext', moduleResolution: 'Bundler', types: [] },
      files: [], references: [{ path: `./packages/${pkg}` }] })
    write(`packages/${pkg}/package.json`, { name: `@fixture/${pkg}`, exports: './src/index.ts' })
    write(`packages/${pkg}/tsconfig.json`, { include: ['src'] })
  }
  write('packages/shared/src/index.ts', `
    export type JsonValue = string | JsonValue[] | { [key: string]: JsonValue }
    export interface Payload { nested: { key: JsonValue } }
    export interface Base { id: string }
    export interface Contribution extends Base { describe(input: Payload): JsonValue }
    export interface Contribution { next?: Contribution }
    export class Provider { get(): Payload { unrelated(); throw 1 } }
    function unrelated() {}
    export interface NotReferenced { omitted: string }
  `)
  write('packages/shared/src/host.ts', "import './index'; declare module './index' { interface Contribution { hostOnly: number } }")
  write('node_modules/external/index.d.ts', 'export interface External { outside: string }')
  write('packages/consumer/src/index.ts', `
    import type { Contribution as Imported, JsonValue } from '../../shared/src/index'
    import type * as shared from '../../shared/src/index'
    export interface Context { worker: Service }
    export type Settings = { [key: string]: JsonValue }
    export interface Service {
      mount(input: Imported, settings: Settings, deps: import('external').External): import('../../shared/src/index').Provider
      load(Imported: shared.Contribution): Imported
    }
  `)
  const client = new WorkspaceAnalyzer({ root, checkDiagnostics: false }).analyzeSources(apiProjection)
    .find(face => face.face === 'client')
  const context = client?.declarations.find(d => d.name === 'Context')
  if (!client || !context) throw new Error('Missing Client fixture')
  const graph = apiGraph({ ...client, domains: { service: context.id } }, [])
  const byId = new Map(graph.declarations.map(d => [d.id, d]))
  const item = (name: string) => graph.declarations.find(d => d.name === name)
  const refs = (name: string) => item(name)?.typeRefs?.map(id => byId.get(id)?.name)
  expect(refs('Settings')).toEqual(['JsonValue'])
  expect(refs('JsonValue')).toEqual(['JsonValue'])
  expect(refs('mount')).toEqual(['Contribution', 'Settings', 'Provider'])
  const links = (name: string) => item(name)?.signatureLinks?.map(({ start, end, target }) => [
    item(name)?.signature?.slice(start, end), byId.get(target)?.name,
  ])
  expect(links('mount')).toEqual([['Imported', 'Contribution'], ['Settings', 'Settings'], ['Provider', 'Provider']])
  expect(links('load')).toEqual([['Contribution', 'Contribution'], ['Imported', 'Contribution']])
  expect(refs('describe')).toEqual(['Payload', 'JsonValue'])
  expect(item('Contribution')?.parts).toHaveLength(1)
  expect(byId.get(item('id')?.owner ?? '')?.name).toBe('Base')
  expect(byId.get(item('get')?.owner ?? '')?.name).toBe('Provider')
  expect(byId.get(item('key')?.parent ?? '')?.name).toBe('nested')
  expect(refs('key')).toEqual(['JsonValue'])
  for (const name of ['External', 'NotReferenced', 'hostOnly', 'unrelated']) expect(item(name)).toBeUndefined()
  expect(client.files).toEqual(['packages/consumer/src/index.ts'])
  expect(client.uses).toEqual([])
})
