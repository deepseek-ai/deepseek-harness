import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { WorkspaceAnalyzer } from '@deepseek-ai/dsh-typert-generator'
import { emptyWorkspace, useMemoryWorkspaces } from '../../generator/tests/type-model-workspace.ts'
import { apiGraph } from '../src/api-graph.ts'
import { apiProjection } from '../src/source-facts.ts'

vi.mock('node:fs', async (original) => {
  const { memoryFileSystem } = await import('../../generator/tests/type-model-workspace.ts')
  return memoryFileSystem(await original<typeof import('node:fs')>())
})
useMemoryWorkspaces()

function collect(extra = '') {
  const root = emptyWorkspace('type-query')
  const pkg = join(root, 'packages/query')
  mkdirSync(join(pkg, 'src'), { recursive: true })
  writeFileSync(join(root, 'tsconfig.client.json'), JSON.stringify({ files: [], references: [{ path: './packages/query' }] }))
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: '@fixture/query', exports: './src/index.ts' }))
  writeFileSync(join(pkg, 'tsconfig.json'), JSON.stringify({ include: ['src'] }))
  writeFileSync(join(pkg, 'factory.ts'), `
    interface Options { root: string }
    interface State { paths: string[] }
    interface Handle<T> { create(): T }
    export interface createFilesStore { label: string }
    export function createFilesStore(): Handle<State>
    export function createFilesStore(config: Options): Handle<State>
    export function createFilesStore(config?: Options): Handle<State> {
      interface Local { hidden: string }
      unrelated()
      throw 1
    }
    function unrelated() {}
    export const reset = (state: State): void => unrelated()
    export class Factory { static open(): State { throw 1 } }
    export class Settings {
      constructor(readonly options: Options, unused: string, readonly enabled = true) {}
    }
    export enum Mode { Read }
  `)
  writeFileSync(join(pkg, 'src/index.ts'), `
    import { createFilesStore as make, Factory, Settings, Mode } from '../factory'
    export interface Context { files: Files }
    export interface Files {
      metadata: make
      instance: ReturnType<ReturnType<typeof make>['create']>
      resetter: typeof import('../factory').reset
      opener: typeof Factory.open
      defaults: [typeof Settings, typeof Mode, typeof Mode.Read]
    }
    ${extra}
  `)
  const [scan] = new WorkspaceAnalyzer({ root, faces: ['client'], checkDiagnostics: false })
    .analyzeSources(apiProjection)
  const context = scan?.declarations.find(item => item.name === 'Context')
  if (!scan || !context) throw new Error('Missing Client fixture')
  return { ...scan, domains: { service: context.id } }
}

it('keeps queried values and their written signatures without counting calls or scanning imported bodies', () => {
  const scan = collect()
  expect(scan.files).toEqual(['packages/query/src/index.ts'])
  expect(scan.uses).toEqual([])
  expect(scan.declarations.map(item => item.name)).not.toContain('Local')
  const byId = new Map(scan.declarations.map(item => [item.id, item]))
  const item = (name: string) => scan.declarations.find(entry => entry.name === name)
  const value = (name: string) => byId.get(item(name)?.valueRefs?.[0] ?? '')
  expect(item('instance')?.valueRefs).toHaveLength(1)
  const factory = value('instance')
  expect(factory).toMatchObject({ kind: 'function', name: 'createFilesStore' })
  expect(factory?.signature?.split('\n')).toEqual([
    'createFilesStore(): Handle<State>',
    'createFilesStore(config: Options): Handle<State>',
    'createFilesStore(config?: Options): Handle<State>',
  ])
  expect(factory?.typeRefs?.map(id => byId.get(id)?.name)).toEqual(['Handle', 'State', 'Options'])
  expect(byId.get(item('metadata')?.typeRefs?.[0] ?? '')?.form).toBe('interface')
  expect(item('instance')?.typeRefs).toBeUndefined()
  expect(value('resetter')?.signature).toBe('reset(state: State): void')
  expect(value('opener')).toMatchObject({ kind: 'member', static: true, signature: 'open(): State' })
  expect(item('defaults')?.typeRefs).toEqual([item('Settings')?.id, item('Mode')?.id])
  expect(item('defaults')?.valueRefs).toBeUndefined()
  expect(item('options')).toMatchObject({
    owner: item('Settings')?.id, signature: 'readonly options: Options', typeRefs: [item('Options')?.id],
  })
  expect(item('enabled')?.signature).toBe('readonly enabled')
  expect(item('unused')).toBeUndefined()
})

it('retains queried declarations and their signature types without treating the factory as an API call target', () => {
  const scan = collect('function setup() { make() }')
  expect(scan.uses).toHaveLength(1)
  const graph = apiGraph(scan, [])
  expect(graph.uses).toEqual([])
  const signatures = scan.declarations.filter(item => item.name !== 'setup')
  expect(graph.declarations.map(item => item.id)).toEqual(signatures.map(item => item.id))
})
