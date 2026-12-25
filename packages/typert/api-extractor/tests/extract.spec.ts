/** API extraction retains source relations beside unsupported workspace imports. */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { WorkspaceTypertGenerator } from '@deepseek-ai/dsh-typert-generator'
import { emptyWorkspace, useMemoryWorkspaces } from '../../generator/tests/type-model-workspace.ts'
import { API_EXPORT_ENTRIES } from '../src/api-export/index.ts'
import { extractApiEvidence } from '../src/index.ts'
import { apiProjection } from '../src/source-facts.ts'

vi.mock('node:fs', async (original) => {
  const { memoryFileSystem } = await import('../../generator/tests/type-model-workspace.ts')
  return memoryFileSystem(await original<typeof import('node:fs')>())
})
useMemoryWorkspaces()

function fixture(built: boolean) {
  const root = emptyWorkspace('partial-api-extraction')
  const write = (file: string, value: string | object): void => {
    const path = join(root, file)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value))
  }
  const packages = ['packages/fixture', 'packages/fixture-runner', 'packages/typert/api-extractor']
  write('tsconfig.host.json', {
    compilerOptions: { module: 'ESNext', moduleResolution: 'Bundler', types: [] },
    files: [], references: packages.map(path => ({ path: `./${path}` })),
  })
  for (const pkg of packages) {
    write(`${pkg}/package.json`, { name: `@fixture/${pkg.split('/').at(-1)}`, type: 'module', exports: './src/index.ts' })
    write(`${pkg}/tsconfig.json`, { include: ['src'] })
  }
  write(API_EXPORT_ENTRIES.host, "export type { Runtime as SERVICE } from '../../../../fixture/src/index'")
  write('packages/fixture/src/index.ts', `
    export interface Logger { warn(message: string): void }
    export interface Runtime { logger: Logger }
    export interface Context extends Runtime {}
  `)
  write('packages/fixture-runner/package.json', {
    name: '@fixture/tools', type: 'module',
    exports: { '.': './src/index.ts', './runner': { types: './lib/types/bin.d.ts', default: './lib/bin.js' } },
  })
  write('packages/fixture-runner/src/index.ts', `
    import type { Context } from '../../fixture/src/index'
    import { runTask } from '@fixture/tools/runner'
    export function entry(ctx: Context) { ctx.logger.warn('fixture'); runTask() }
    export function caller(ctx: Context) { entry(ctx) }
  `)
  if (built) write('packages/fixture-runner/lib/types/bin.d.ts', 'export declare function runTask(): void')
  return root
}

it.each([
  { state: 'built', built: true },
  { state: 'clean', built: false },
])('extracts legal source evidence with an unsupported runner import on a $state tree', ({ built }) => {
  const root = fixture(built)
  if (built) {
    const strict = new WorkspaceTypertGenerator(root, { checkDiagnostics: false, rejectBuildOutputs: true })
    expect(() => strict.analyzeSources(apiProjection)).toThrow('packages/fixture-runner/lib/types/bin.d.ts')
  }
  const evidence = extractApiEvidence(root)
  expect(evidence.remote).toEqual([])
  expect(evidence.faces.map(face => face.face)).toEqual(['host'])
  const [host] = evidence.faces
  if (!host) throw new Error('Missing Host evidence')
  const name = (id?: string) => host.declarations.find(item => item.id === id)?.name
  expect(host.declarations.map(item => item.name)).toEqual(expect.arrayContaining(['Runtime', 'Context', 'Logger', 'entry', 'caller', 'warn']))
  expect(name(host.domains?.service)).toBe('Runtime')
  expect(host.uses).toEqual(expect.arrayContaining([
    expect.objectContaining({ container: host.declarations.find(item => item.name === 'entry')?.id,
      target: host.declarations.find(item => item.name === 'warn')?.id,
      marks: [{ domain: 'service', role: 'read', key: 'logger' }] }),
    expect.objectContaining({ container: host.declarations.find(item => item.name === 'caller')?.id,
      target: host.declarations.find(item => item.name === 'entry')?.id }),
  ]))
  expect(host.files).toEqual(expect.arrayContaining(['packages/fixture/src/index.ts', 'packages/fixture-runner/src/index.ts']))
  expect(host.files.some(file => file.includes('/lib/'))).toBe(false)
  expect(host.declarations.some(item => item.at.file.includes('/lib/') || item.name === 'runTask')).toBe(false)
  expect(host.uses.some(use => use.at.file.includes('/lib/') || name(use.target) === 'runTask')).toBe(false)
  expect(host.typeUses?.some(use => use.at.file.includes('/lib/'))).toBe(false)
  const declarations = new Set(host.declarations.map(item => item.id))
  for (const use of host.uses) if (use.target) expect(declarations.has(use.target)).toBe(true)
})
