import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'
import { expect, it, vi } from 'vitest'
import { WorkspaceAnalyzer, WorkspaceCaches, type SourceProjection } from '../src/index.ts'
import { emptyWorkspace, useMemoryWorkspaces } from './type-model-workspace.ts'

vi.mock('node:fs', async (original) => {
  const { memoryFileSystem } = await import('./type-model-workspace.ts')
  return memoryFileSystem(await original<typeof import('node:fs')>())
})
useMemoryWorkspaces()

function workspace(source: string, caches?: WorkspaceCaches) {
  const root = emptyWorkspace('source-declarations')
  const pkg = join(root, 'packages/fixture')
  mkdirSync(join(pkg, 'src'), { recursive: true })
  writeFileSync(join(root, 'tsconfig.host.json'), JSON.stringify({ compilerOptions: { strict: true, types: [] },
    files: [], references: [{ path: './packages/fixture' }] }))
  writeFileSync(join(pkg, 'tsconfig.json'), JSON.stringify({ include: ['src'] }))
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: '@fixture/sources', exports: './src/index.ts' }))
  writeFileSync(join(pkg, 'src/index.ts'), source)
  return new WorkspaceAnalyzer({ root, faces: ['host'], checkDiagnostics: false, ...(caches ? { caches } : {}) })
}

function collect(source: string) {
  const [result] = workspace(source).analyzeSources()
  if (!result) throw new Error('Missing Host fixture')
  return result
}

it('returns a plain snapshot with one lexical owner per physical call, including construction and super', () => {
  const snapshot = collect(`
    export class Job { constructor() {} run(): void {} }
    class Child extends Job { constructor() { super() } }
    function use() { new Child().run() }
  `)
  const names = new Map(snapshot.declarations.map(d => [d.id, d.name]))
  expect(snapshot.calls.map(c => [c.kind, names.get(c.container ?? ''), names.get(c.target ?? '')])).toEqual([
    ['super', 'constructor', 'constructor'], ['call', 'use', 'run'], ['new', 'use', 'constructor'],
  ])
  expect(JSON.parse(JSON.stringify(snapshot))).toEqual(snapshot)
  expect(snapshot).not.toHaveProperty('sites')
})

it('queries one member without counting its shared signatures, possible targets or namesakes as direct calls', () => {
  const face = collect(`
    type Task = () => void
    interface Api { save: Task; load: Task }
    interface Other { save: Task }
    function use(api: Api, other: Other, key: 'save' | 'load') { api.save(); other.save(); api[key]() }
  `)
  const api = face.declarations.find(item => item.name === 'Api')
  const task = face.declarations.find(item => item.name === 'Task')
  if (!api || !task) throw new Error('Missing fixture types')
  const [save, load] = face.membersOf(api.id)
  if (!save || !load) throw new Error('Missing callable properties')
  expect(face.declaration(save.id)).toBe(save)
  expect(face.callersOf(save.id)).toEqual([face.calls[0]])
  expect(face.callersOf(load.id)).toEqual([])
  expect(face.callersOf(task.id)).toEqual([])
  expect(face.referencesTo(task.id).map(use => use.enclosing)).toEqual(['save', 'load', 'save'])
  expect(face.membersOf('absent')).toEqual([])
  expect(face.referencesTo('absent')).toEqual([])
  expect(face.declaration('absent')).toBeUndefined()
  expect(JSON.parse(JSON.stringify(face))).toEqual(face)
})

it('keeps syntax queries local to the same binding and returns the original resolved call', () => {
  const analyzer = workspace(`
    function run(value: string) { return value }
    function pass(value: string) {
      const data = { value }
      function inner(value: string) { return value }
      run(value)
    }
  `)
  const [result] = analyzer.analyzeSources(() => ({
    roots: [],
    read(face) {
      const site = face.sites.find(s => 'call' in s)
      if (!site || !('call' in site) || !ts.isCallExpression(site.node)) throw new Error('Missing call')
      const parent = ts.findAncestor(site.node, ts.isFunctionDeclaration)
      const param = parent?.parameters[0]
      if (!parent || !param) throw new Error('Missing parameter')
      expect(face.callAt(site.node)?.call).toBe(face.snapshot.calls[0])
      expect(face.declarationOf(parent)?.id).toBe(site.call.container)
      expect(face.valueReferences(param, parent).map(node => node.parent.kind)).toEqual([
        ts.SyntaxKind.ShorthandPropertyAssignment, ts.SyntaxKind.CallExpression,
      ])
      return face.snapshot.calls.length
    },
  }))
  expect(result).toBe(1)
})

it('releases the borrowed host after selection or projection throws, and reopens it for the next scan', () => {
  const caches = new WorkspaceCaches()
  const analyzer = workspace('export interface Entry { read(): void }', caches)
  const release = vi.spyOn(caches, 'releaseHost')
  const fail = (): never => { throw new Error('projection stopped') }
  expect(() => analyzer.analyzeSources(fail)).toThrow('projection stopped')
  expect(() => analyzer.analyzeSources(() => ({ roots: [], read: fail }))).toThrow('projection stopped')
  expect(analyzer.analyzeSources()[0]?.declarations.map(item => item.name)).toEqual(['Entry', 'read'])
  expect(release.mock.calls).toEqual([['host'], ['host'], ['host']])
})

it('distinguishes abstract classes, properties, methods and accessors without printing implementations or defaults', () => {
  const abstract = collect(`
    interface Payload {}
    abstract class Store {
      abstract readonly value: Payload
      abstract read(input?: Payload): Payload
      abstract get active(): Payload
      abstract set active(input: Payload)
    }
  `).declarations
  const concrete = collect(`
    interface Payload {}
    class Store {
      readonly value: Payload = {}
      read(input: Payload = { key: 123 }): Payload { return input }
      get active(): Payload { return this.value }
      set active(input: Payload) { void input }
    }
  `).declarations
  expect(abstract.map(item => item.id)).toEqual(concrete.map(item => item.id))
  expect(abstract.map(item => item.signature)).toEqual([
    'interface Payload', 'abstract class Store', 'abstract readonly value: Payload', 'abstract read(input?: Payload): Payload',
    'abstract get active(): Payload\nabstract set active(input: Payload)',
  ])
  expect(concrete.map(item => item.signature)).toEqual([
    'interface Payload', 'class Store', 'readonly value: Payload', 'read(input?: Payload): Payload',
    'active(): Payload\nactive(input: Payload)',
  ])
  for (const items of [abstract, concrete]) {
    const links = items.flatMap(item => item.signatureLinks?.map(({ start, end, target }) =>
      [item.signature?.slice(start, end), target]) ?? [])
    expect(links).toEqual(Array.from({ length: 5 }, () => ['Payload', items[0]?.id]))
  }
})

it('keeps the name and modifiers of an unannotated field without publishing its initializer', () => {
  const read = (modifier: string) => collect(`export class Box { ${modifier} value = 'hidden' }`)
    .declarations.find(d => d.name === 'value')
  expect(read('readonly')?.signature).toBe('readonly value')
  expect(read('')?.signature).toBe('value')
})

it.each(['', 'abstract '])('keeps a stable read/write surface for %saccessors in either order', (modifier) => {
  const get = `${modifier}get active(): Value ${modifier ? ';' : '{return {}}'}`
  const set = `${modifier}set active(input: Value) ${modifier ? ';' : '{}'} `
  const surface = (pair: string) => {
    const { declarations } = collect(`interface Value {} export ${modifier}class Box { ${pair} }`)
    const d = declarations.find(item => item.name === 'active')
    if (!d) throw new Error('Missing accessor')
    return { id: d.id, member: d.member, signature: d.signature, links: d.signatureLinks, doc: d.doc }
  }
  const both = surface(`\n/** Read. */\n${get}\n/** Write. */\n${set}`)
  expect(both.member).toBe('get')
  expect(both.doc).toBe('Read.\nWrite.')
  expect(both).toEqual(surface(`\n/** Write. */\n${set}\n/** Read. */\n${get}`))
  expect(both.links).toHaveLength(2)
  expect(surface(set).member).toBe('set')
  expect(surface(get).signature).not.toBe(both.signature)
})

it('distinguishes external bases by package and declaring module independently of install location and declaration order', () => {
  const collectBases = (names: string[], install = 'node_modules') => {
    const root = emptyWorkspace('external-bases')
    for (const name of names) {
      const dir = join(root, install, name)
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'index.d.ts'), 'export interface Base {}')
    }
    mkdirSync(join(root, 'packages/sample/src'), { recursive: true })
    writeFileSync(join(root, 'tsconfig.host.json'), JSON.stringify({ files: [], compilerOptions: {
      module: 'ESNext', moduleResolution: 'Bundler', types: [],
      ...(install === 'node_modules' ? {} : { paths: { '*': [`./${install}/*`] } }),
    }, references: [{ path: './packages/sample' }] }))
    writeFileSync(join(root, 'packages/sample/package.json'), JSON.stringify({ name: '@fixture/example', exports: './src/index.ts' }))
    writeFileSync(join(root, 'packages/sample/tsconfig.json'), JSON.stringify({ include: ['src'] }))
    const imports = names.map((name, i) => `import { Base as Base${i} } from '${name}'`)
    const derived = names.map((_, i) => `export interface Derived${i} extends Base${i} {}`)
    const read = (order: string[]) => {
      writeFileSync(join(root, 'packages/sample/src/index.ts'), [...imports, ...order, 'export class Failure extends Error {}'].join('\n'))
      const [face] = new WorkspaceAnalyzer({ root, faces: ['host'], checkDiagnostics: false }).analyzeSources()
      return Object.fromEntries((face?.declarations ?? []).map(d => [d.name, d.heritage?.[0]?.target]))
    }
    const ids = read(derived)
    if (derived.length > 1) expect(read(derived.toReversed())).toEqual(ids)
    return ids
  }
  const names = ['one', '@scope/two', '@scope/two/a', '@scope/two/b']
  const ids = collectBases(names)
  expect(ids).toEqual(collectBases(names, 'node_modules/.pnpm/example@1.2.3/node_modules'))
  expect(ids).toEqual({
    Derived0: 'external:one/index.d.ts#Base',
    Derived1: 'external:@scope/two/index.d.ts#Base',
    Derived2: 'external:@scope/two/a/index.d.ts#Base',
    Derived3: 'external:@scope/two/b/index.d.ts#Base',
    Failure: 'external:global#Error',
  })
  expect(collectBases(['@scope/two/b']).Derived0).not.toBe(collectBases(['@scope/two/a']).Derived0)
})

it('marks callable properties without calls, including nullable, inferred and private properties', () => {
  const { declarations } = collect(`
    type Handler = () => void
    class Worker {
      optional?: Handler | null
      private work = () => {}
      protected idle: number = 0
      constructor(public readonly handle: Handler, ordinary: string) {}
      run(cb: Handler) { const local = cb }
    }
  `)
  expect(declarations.filter(item => item.callable).map(item => item.name)).toEqual(['optional', 'work', 'handle'])
  expect(declarations.find(item => item.name === 'work')).toMatchObject({ member: 'property', visibility: 'private' })
  expect(declarations.find(item => item.name === 'handle')).toMatchObject({ owner: declarations.find(item => item.name === 'Worker')?.id })
  expect(declarations.map(item => item.name)).not.toContain('ordinary')
  expect(declarations.map(item => item.name)).not.toContain('local')
})

it('indexes reused callable properties independently of their signatures and skips data fields', () => {
  const snapshot = collect(`
    type Handler = () => void
    declare const optional: Handler | undefined
    declare const source: { action: Handler; label: string }
    const count = 1
    function run(): void {}
    class Api { nested = { run, copy: run, optional, unused: source.action, count, size: count, text: source.label } }
    function use(api: Api) { api.nested.run(); api.nested.copy(); api.nested.optional?.(); run() }
  `)
  const fn = snapshot.declarations.find(item => item.kind === 'function' && item.name === 'run')
  const nested = snapshot.declarations.find(item => item.name === 'nested')
  const handler = snapshot.declarations.find(item => item.name === 'Handler')
  if (!fn || !nested || !handler) throw new Error('Missing fixture declarations')
  const fields = snapshot.membersOf(nested.id)
  expect(fields.map(field => field.name)).toEqual(['run', 'copy', 'optional', 'unused'])
  for (const field of fields) {
    expect(field).toMatchObject({ member: 'property', callable: true, parent: nested.id, signature: field.name })
  }
  expect(snapshot.calls.map(call => [call.target, call.signatureTarget])).toEqual([
    [fields[0]?.id, fn.id], [fields[1]?.id, fn.id], [fields[2]?.id, handler.id], [fn.id, undefined],
  ])
  expect(snapshot.callersOf(fn.id)).toEqual([snapshot.calls[3]])
})

it('distinguishes a callable object member from destructuring assignments to existing variables', () => {
  const snapshot = collect(`
    function run(): void {}
    const box = { run }
    function unpack() {
      let run: () => void;
      ({ run } = box);
      ({ run: run } = box);
      ({ child: { run } } = { child: box });
      for ({ run } of [box]) {}
    }
  `)
  expect(snapshot.declarations.filter(item => item.kind === 'member').map(item => item.name)).toEqual(['run'])
})

it('completes mapped members and their signature links before any read, independently of query order', () => {
  const analyzer = workspace(`
    type Write = () => void
    type Methods = { [K in 'warn' | 'run/start']: Write }
    export interface Logger extends Methods { 'mapped:warn': string }
    export interface Entry { logger: Logger }
    function use(log: Logger) { log.warn(); log.warn() }
  `)
  const project = (reverse: boolean): SourceProjection<readonly string[]> => (context) => {
    const exports = context.exportsAt('packages/fixture/src/index.ts')
    const declaration = exports.get('Entry')?.declarations?.[0]
    if (!declaration || !ts.isInterfaceDeclaration(declaration)) throw new Error('Missing fixture entry')
    return {
      roots: [{ declaration, traversal: 'nested' }],
      read(face) {
        const before = face.snapshot.declarations.map(d => d.id)
        const entry = face.declarationOf(declaration)
        if (!entry) throw new Error('Missing entry identity')
        expect(entry.signature).toBe('interface Entry')
        const ids = [...face.surface.get(entry.id) ?? []]
        for (const id of reverse ? ids.reverse() : ids) expect(face.snapshot.declaration(id)).toBeDefined()
        expect(face.declarationOf(declaration)).toBe(entry)
        expect(face.snapshot.declarations.map(d => d.id)).toEqual(before)
        expect(face.snapshot.calls.map(c => face.snapshot.declaration(c.target ?? '')?.name)).toEqual(['warn', 'warn'])
        for (const mapped of face.snapshot.declarations.filter(item => item.mapped)) {
          expect(face.memberAt(mapped.at)).toBeUndefined()
        }
        return ids.sort()
      },
    }
  }
  expect(analyzer.analyzeSources(project(false))).toEqual(analyzer.analyzeSources(project(true)))
  const [snapshot] = analyzer.analyzeSources(() => ({ roots: 'all', read: face => face.snapshot }))
  if (!snapshot) throw new Error('Missing Host fixture')
  const { declarations } = snapshot
  const logger = declarations.find(item => item.name === 'Logger')
  const mapped = declarations.filter(item => item.mapped && item.owner === logger?.id)
  expect(mapped.map(item => item.id)).toEqual([`${logger?.id}.mapped:warn`, `${logger?.id}.mapped:run%2Fstart`])
  expect(new Set(declarations.map(item => item.id)).size).toBe(declarations.length)
  for (const item of mapped) {
    expect(item).toMatchObject({ at: logger?.at, package: logger?.package, owner: logger?.id, kind: 'member', member: 'property',
      callable: true, typeRefs: [declarations.find(d => d.name === 'Write')?.id] })
    expect(item.signature).toBeUndefined()
  }
})

it('keeps type and value references separate and attributes calls only to direct signature owners', () => {
  const { declarations, calls, typeUses } = collect(`
    interface Token { id: string }
    function Token(id: string): Token { return { id } }
    /** Read {@link Token}. */
    type Reader = ((token: Token) => void) | undefined
    type Factory = typeof Token
    function use(read: Reader, callback: () => void) { read?.(Token('x')); callback() }
  `)
  const [type, fn] = declarations.filter(item => item.name === 'Token')
  expect(type?.id).not.toBe(fn?.id)
  const names = new Map(declarations.map(d => [d.id, d.name]))
  expect(calls.map(c => names.get(c.signatureTarget ?? c.target ?? ''))).toEqual(['Reader', 'Token', undefined])
  expect(declarations.find(item => item.name === 'Reader')).toMatchObject({ doc: 'Read {@link Token}.', typeRefs: [type?.id] })
  expect(declarations.find(item => item.name === 'Factory')?.valueRefs).toEqual([fn?.id])
  expect(typeUses.filter(use => use.target === type?.id).map(use => [use.kind, use.enclosing])).toEqual([
    ['type', 'Token'], ['doc', 'Reader'], ['type', 'Reader'],
  ])
})
