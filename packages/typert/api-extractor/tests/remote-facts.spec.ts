import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { WorkspaceAnalyzer } from '@deepseek-ai/dsh-typert-generator'
import { emptyWorkspace, useMemoryWorkspaces } from '../../generator/tests/type-model-workspace.ts'
import { API_EXPORT_ENTRIES } from '../src/api-export/index.ts'
import { apiProjection } from '../src/source-facts.ts'

vi.mock('node:fs', async (original) => {
  const { memoryFileSystem } = await import('../../generator/tests/type-model-workspace.ts')
  return memoryFileSystem(await original<typeof import('node:fs')>())
})
useMemoryWorkspaces()

const generated = 'packages/sample/lib/typert.remote-client.d.ts'
const roles = 'Client as REMOTE_CLIENT, Maps as REMOTE_NAMESPACES, Context as SERVICE'
const mapping = 'type Keys = { [Name in keyof Channels as `topic::${Name & string}`]: Channels[Name] }'
const extension = "declare module './api' { interface Context extends Keys {} }"

function scan(source = '', entry = roles) {
  const root = emptyWorkspace('client-mounts')
  function write(file: string, data: string | object): void {
    const path = join(root, file)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, typeof data === 'string' ? data : JSON.stringify(data))
  }
  const projects = ['packages/sample', 'packages/typert/api-extractor']
  write('tsconfig.client.json', { compilerOptions: { module: 'ESNext', moduleResolution: 'Bundler', types: [] },
    files: [], references: projects.map(path => ({ path: `./${path}/tsconfig.client.json` })) })
  for (const pkg of projects) {
    write(`${pkg}/package.json`, { name: `@fixture/${pkg.split('/').at(-1)}`, exports: './src/index.ts' })
    write(`${pkg}/tsconfig.client.json`, { include: ['src'] })
  }
  write(API_EXPORT_ENTRIES.client, `export type { ${entry} } from '../../../../sample/src/api'`)
  write('packages/sample/src/api.ts', `
    export interface Maps {}
    export interface Client extends Maps { $mount(value: object): void }
    export interface Context { bridge: Client }
    export class Service { constructor(ctx: Context, name: string) {} }
    export function forward(ctx: Context, value: object) { ctx.bridge.$mount(value) }
    export function changed(ctx: Context, value: object) { value = {}; ctx.bridge.$mount(value) }
  `)
  write('packages/sample/src/context.ts', `import { Service, type Client, type Context, type Maps as Channels } from './api'
${source}`)
  write('packages/sample/src/index.ts', `import descriptor from '../lib/typert.remote-client'
    import { forward, changed, type Context } from './api'
    export function apply(ctx: Context, unrelated: { $mount(x: object): void }) {
      ctx.bridge.$mount(descriptor)
      for (const input of [descriptor, {}]) ctx.bridge.$mount(input)
      unrelated.$mount(descriptor)
      forward(ctx, descriptor)
      changed(ctx, descriptor)
    }`)
  const overlay = new Map([[generated, `declare module '../src/api' { interface Maps { probe?: string } }
    declare const sample: object; export default sample`]])
  const [face] = new WorkspaceAnalyzer({ root, faces: ['client'], checkDiagnostics: false })
    .analyzeSources(apiProjection, overlay)
  if (!face) throw new Error('No Client face')
  return face
}

it('joins only the selected mount member to direct, listed and forwarded generated contributions', () => {
  const face = scan()
  const mounts = face.uses.flatMap(use => use.mount ?? [])
  expect(mounts.filter(m => m.file).map(m => [m.file, m.at.line]).sort()).toEqual([[generated, 4], [generated, 5], [generated, 7]])
  expect(mounts.filter(m => !m.file).map(m => m.at.line).sort((a, b) => a - b)).toEqual([5, 7])
  expect(face.remoteNaming).toBeUndefined()
})

it('does not mount through a borrowed method signature', () => {
  const face = scan(`
    function use(fn: Client['$mount'], other: { $mount: Client['$mount'] }, ctx: Context) {
      fn({}); other.$mount({})
      const mount = ctx.bridge.$mount
      mount({})
    }`)
  const calls = face.uses.filter(use => use.at.file === 'packages/sample/src/context.ts')
  expect(calls.map(use => use.mount?.length)).toEqual([undefined, undefined, 1])
})

it('reads the marked namespace map through an import alias and a merged Context, without a provider', () => {
  const face = scan(`${mapping}
    interface Maps { probe?: string }
    type OtherKeys = { [Name in keyof Maps as \`other:\${Name}\`]: Maps[Name] }
    declare module './api' { interface Context extends OtherKeys {} }
    ${extension}`)
  expect(face.remoteNaming).toEqual({ rule: { basis: 'mapped', prefix: 'topic::', template: 'topic::${Name & string}',
    declaration: { file: 'packages/sample/src/context.ts', line: 2, column: mapping.indexOf('`') + 1 } } })
})

it('does not infer naming from service construction reached through a mount helper', () => {
  const face = scan(`
    class Root extends Service implements Client {
      constructor(ctx: Context) { super(ctx, 'bridge') }
      $mount(value: object) { this.install({ bridge: this }, 'example') }
      install(ctx: Context, id: string) { new Child(ctx, id) }
    }
    class Child extends Service { constructor(ctx: Context, key: string) { super(ctx, build(key)) } }
    function build(label: string) { return \`bridge:\${label}\` }
  `, `${roles}, Service as SERVICE_PROVIDER`)
  expect(face.remoteNaming).toBeUndefined()
})

it('does not treat an unmarked client method as a mount operation', () => {
  const face = scan(`${mapping}\n${extension}`, 'Context as SERVICE, Maps as REMOTE_NAMESPACES')
  expect(face.uses.flatMap(use => use.mount ?? [])).toEqual([])
  expect(face.remoteNaming).toBeUndefined()
})

it('requires the marked Context and namespace map to participate in the same declaration', () => {
  expect(scan(mapping).remoteNaming).toBeUndefined()
  expect(scan(`${mapping}\n${extension}`, 'Client as REMOTE_CLIENT, Context as SERVICE').remoteNaming).toBeUndefined()
  expect(scan(`${mapping}\n${extension}`, 'Client as REMOTE_CLIENT, Maps as REMOTE_NAMESPACES').remoteNaming).toBeUndefined()
})

it('leaves two namespace mappings on different Context declarations ambiguous', () => {
  expect(scan(`${mapping}\n${extension}
    type OtherKeys = { [K in keyof Channels as \`alternative:\${K}\`]: Channels[K] }
    declare module './api' { interface Context extends OtherKeys {} }
  `).remoteNaming).toBeUndefined()
})

it.each([
  '[K in keyof Maps as `topic:${K}`]: Maps[K]',
  '[K in keyof Channels as `topic:${K}`]: Maps[K]',
  '[K in keyof Channels as `topic:${K}`]: Channels["probe"]',
  '[K in keyof Channels as `topic:${Uppercase<K>}`]: Channels[K]',
  '[K in keyof Channels as `topic:${K}:suffix`]: Channels[K]',
  '[K in keyof Channels as `topic:${K}:${K}`]: Channels[K]',
])('rejects a mapping that does not prefix the marked namespace keys unchanged: %s', (fields) => {
  expect(scan(`interface Maps { probe?: string }\ntype Keys = { ${fields} }\n${extension}`).remoteNaming).toBeUndefined()
})
