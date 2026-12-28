/** Call targets and receiver paths from the same source projection. */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { WorkspaceAnalyzer } from '../src/index.ts'
import { emptyWorkspace, useMemoryWorkspaces } from './type-model-workspace.ts'

vi.mock('node:fs', async (original) => {
  const { memoryFileSystem } = await import('./type-model-workspace.ts')
  return memoryFileSystem(await original<typeof import('node:fs')>())
})
useMemoryWorkspaces()

function scan(source: string) {
  const root = emptyWorkspace('source-bindings')
  const pkg = join(root, 'packages/fixture')
  mkdirSync(join(pkg, 'src'), { recursive: true })
  writeFileSync(join(root, 'tsconfig.host.json'), JSON.stringify({ compilerOptions: { strict: true, types: [] },
    files: [], references: [{ path: './packages/fixture' }] }))
  writeFileSync(join(pkg, 'tsconfig.json'), JSON.stringify({ include: ['src'] }))
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: '@fixture/bindings', exports: './src/index.ts' }))
  writeFileSync(join(pkg, 'src/index.ts'), source)
  const [result] = new WorkspaceAnalyzer({ root, faces: ['host'], checkDiagnostics: false }).analyzeSources(() => ({
    roots: [],
    read: face => ({
      snapshot: face.snapshot,
      paths: face.sites.flatMap(site => 'call' in site ? [site.path.map(access =>
        access.properties.map(property => property.name).join('|') + (access.optional ? '?' : ''))] : []),
    }),
  }))
  if (!result) throw new Error('Missing Host fixture')
  return result
}

it('binds wrapped function initializers to their variables and distinguishes later uses of the signature', () => {
  const { snapshot } = scan(`
    interface Api { run(): void }
    const helper = ((api: Api): void => api.run()) satisfies (api: Api) => void
    const call = (function invoke(api: Api): void { helper(api) }) as (api: Api) => void
    const alias = call
    const box = { helper }
    function start(api: Api) { alias(api); box.helper(api) }
  `)
  const helper = snapshot.declarations.find(d => d.kind === 'function' && d.name === 'helper')
  const call = snapshot.declarations.find(d => d.name === 'call')
  expect(helper?.signature).toBe('helper(api: Api): void')
  expect(call?.signature).toBe('call(api: Api): void')
  const name = (id?: string) => id && snapshot.declaration(id)?.name
  expect(snapshot.calls.map(site => [name(site.container), name(site.target), site.signatureTarget])).toEqual([
    ['helper', 'run', undefined], ['call', 'helper', undefined], ['start', 'call', undefined], ['start', 'helper', helper?.id],
  ])
  expect(snapshot.calls[3]?.target).not.toBe(helper?.id)
  if (!helper) throw new Error('Missing helper')
  expect(snapshot.aliasesOf(helper.id)).toEqual([snapshot.calls[3]?.target])
  expect(snapshot.callersOf(helper.id)).toEqual([snapshot.calls[1]])
})

it('retains source initializer aliases across writes without borrowing callback signatures', () => {
  const { snapshot } = scan(`
    function helper() {}
    const stable = helper
    const box = { helper, renamed: stable, overwritten: helper }
    box['overwritten'] = () => {}
    function borrow(callback: typeof helper) { return { callback } }
  `)
  const fn = snapshot.declarations.find(d => d.kind === 'function' && d.name === 'helper')
  if (!fn) throw new Error('Missing helper')
  expect(snapshot.aliasesOf(fn.id).map(id => snapshot.declaration(id)?.name)).toEqual(['helper', 'renamed', 'overwritten'])
  expect(snapshot.callersOf(fn.id)).toEqual([])
})

it('links initializer signatures to each compiler-resolved function without requiring one runtime value', () => {
  const { snapshot } = scan(`
    declare const choose: boolean
    function first(value: 'first') { return value }
    function second(value: 'second') { return value }
    const box = { selected: choose ? first : second }
    box.selected = first
  `)
  const selected = snapshot.declarations.find(item => item.name === 'selected')
  const functions = snapshot.declarations.filter(item => item.kind === 'function')
  expect(functions.map(item => item.name)).toEqual(['first', 'second'])
  expect(functions.map(item => snapshot.aliasesOf(item.id))).toEqual([[selected?.id], [selected?.id]])
})

it('scans type-known receivers through factories, short circuits, assertions, writes and every source branch', () => {
  const { snapshot } = scan(`
    interface Port { open(): void }
    declare function select(): Port
    function work(port: Port, other: Port, maybe: Port | undefined, choose: boolean) {
      port = other
      port.open()
      select().open()
      ;(maybe ?? other).open()
      ;(maybe || other).open()
      ;(choose ? port : other).open()
      ;(port as Port).open()
      ;(<Port>port).open()
      if (false) port.open()
      if (choose) port.open()
      else other.open()
    }
  `)
  const open = snapshot.declarations.find(item => item.name === 'open')
  const work = snapshot.declarations.find(item => item.name === 'work')
  const calls = snapshot.calls.filter(call => call.target === open?.id)
  expect(open).toBeDefined()
  expect(calls).toHaveLength(10)
  expect(calls.every(call => call.container === work?.id && call.candidates === undefined)).toBe(true)
})

it('preserves distinct member declarations from actual compiler unions without expanding source values', () => {
  const { snapshot } = scan(`
    interface One { kind: 'one'; run(): void }
    interface Two { kind: 'two'; run(): void }
    declare function select(): One | Two
    function work(one: One, two: Two, choose: boolean) {
      ;(choose ? one : two).run()
      const box = { chosen: choose ? one : two }
      box.chosen.run()
      select().run()
      ;(one as One | Two).run()
    }
  `)
  const run = snapshot.declarations.filter(item => item.name === 'run').map(item => item.id).sort()
  expect(run).toHaveLength(2)
  expect(snapshot.calls.filter(call => call.reason === 'multiple').map(call => [call.target, call.candidates]))
    .toEqual(Array.from({ length: 4 }, () => [undefined, run]))
})

it.each([
  { name: 'named functions', source: `function one(ctx: Context): string { ctx.api.run(); return 'one' }
    function two(ctx: Context): number { ctx.api.run(); return 2 }`, annotation: '', assertion: '' },
  { name: 'identical function signatures', source: `function one(ctx: Context): string { ctx.api.run(); return 'one' }
    function two(ctx: Context): string { ctx.api.run(); return 'two' }`, annotation: ': typeof one | typeof two',
  assertion: ' as typeof one | typeof two' },
  { name: 'arrow function owners', source: `const one = (ctx: Context): string => { ctx.api.run(); return 'one' }
    const two = (ctx: Context): number => { ctx.api.run(); return 2 }`, annotation: '', assertion: '' },
])('retains direct compiler-union candidates from $name without selecting a runtime value', ({ source, annotation, assertion }) => {
  const { snapshot } = scan(`
    interface Context { api: { run(): void } }
    ${source}
    function work(ctx: Context, flag: boolean) {
      const selected${annotation} = flag ? one : two
      selected(ctx)
      ;((flag ? one : two)${assertion})(ctx)
    }
    function borrowed(ctx: Context, callback: typeof one | typeof two) {
      const alias = callback
      callback(ctx); alias(ctx)
    }
  `)
  const targets = snapshot.declarations.filter(item => item.kind === 'function' && ['one', 'two'].includes(item.name))
    .map(item => item.id).sort()
  const work = snapshot.declarations.find(item => item.name === 'work')
  const borrowed = snapshot.declarations.find(item => item.name === 'borrowed')
  expect(targets).toHaveLength(2)
  expect(snapshot.calls.filter(call => call.container === work?.id)
    .map(call => [call.target, call.candidates, call.reason, call.signatureTarget]))
    .toEqual([[undefined, targets, 'multiple', undefined], [undefined, targets, 'multiple', undefined]])
  expect(snapshot.calls.filter(call => call.container === borrowed?.id)
    .map(call => [call.target, call.candidates, call.reason, call.signatureTarget]))
    .toEqual([[undefined, undefined, 'unresolved', undefined], [undefined, undefined, 'unresolved', undefined]])
})

it('retains a signature dependency when a callback or factory result has no indexed callee declaration', () => {
  const { snapshot } = scan(`
    type Task = () => void
    declare function factory(): Task
    function work(callback: Task) { callback(); factory()() }
  `)
  const task = snapshot.declarations.find(item => item.name === 'Task')
  const factory = snapshot.declarations.find(item => item.name === 'factory')
  expect(task).toBeDefined()
  expect(snapshot.calls.map(call => [call.target, call.signatureTarget])).toEqual([
    [undefined, task?.id], [undefined, task?.id], [factory?.id, undefined],
  ])
})

it('retains indexed source symbols when a callee type is open without inventing targets for unindexed values', () => {
  const { snapshot } = scan(`
    interface Port { run: any; pending: unknown }
    const helper: any = () => {}
    function work(port: Port, missing: any) { helper(); port.run(); port.pending(); missing() }
  `)
  const helper = snapshot.declarations.find(item => item.name === 'helper')
  const run = snapshot.declarations.find(item => item.name === 'run')
  const pending = snapshot.declarations.find(item => item.name === 'pending')
  expect([helper, run, pending].every(item => item !== undefined)).toBe(true)
  expect(snapshot.calls.map(call => [call.target, call.signatureTarget])).toEqual([
    [helper?.id, undefined], [run?.id, undefined], [pending?.id, undefined], [undefined, undefined],
  ])
  expect(snapshot.calls[3]?.reason).toBe('unresolved')
})

it('uses the nearest named lexical container for inline functions without proving when they execute', () => {
  const { snapshot } = scan(`
    function entry() {}
    declare function accept(callback: () => void): void
    function outer() {
      accept(() => entry())
      return () => entry()
    }
    class Box {
      field = () => entry()
      value = entry()
      static { entry() }
      method(value = entry()) { (() => entry())() }
    }
  `)
  const entry = snapshot.declarations.find(item => item.name === 'entry')
  expect(snapshot.calls.filter(call => call.target === entry?.id).map(call => snapshot.declaration(call.container ?? '')?.name))
    .toEqual(['outer', 'outer', 'field', 'value', 'Box', 'method', 'method'])
})

it('retains object binding paths across renames, nested patterns and optional aliases', () => {
  const { paths, snapshot } = scan(`
    type Tools = { [K in 'run' | 'stop' as K]: () => void }
    interface Port { open(): void; dynamic: any; tools: Tools }
    interface Root { port: Port }
    function work(root: Root, wrapper?: { root: Root }) {
      const { port: alias } = root
      const copy = alias
      copy.open(); alias.dynamic()
      const { port: { open: launch, tools: { run } } } = root
      launch(); run()
      const { open: nested } = alias
      nested()
      const { port } = wrapper?.root!
      port.open()
    }
    function unpack({ port: { open: start } }: Root) { start() }
  `)
  expect(paths.slice(0, 6)).toEqual([
    ['port', 'open'], ['port', 'dynamic'], ['port', 'open'], ['port', 'tools', 'run'], ['port', 'open'], ['root?', 'port', 'open'],
  ])
  const open = snapshot.declarations.find(item => item.name === 'open')
  const dynamic = snapshot.declarations.find(item => item.name === 'dynamic')
  const run = snapshot.declarations.find(item => item.name === 'run' && item.mapped)
  expect(open).toBeDefined()
  expect(run).toBeDefined()
  expect(snapshot.calls.map(site => site.target)).toEqual([open?.id, dynamic?.id, open?.id, run?.id, open?.id, open?.id, open?.id])
})

it('keeps the declared member target distinct from the expression that supplied the receiver', () => {
  const { paths, snapshot } = scan(`
    interface Port { run(): void }
    interface Root { port: Port }
    declare const root: Root
    const { run }: Port = root.port
    run()
    function use({ run: start }: Port = root.port) { start() }
    const { run: asserted } = (root.port as { run(): void })
    asserted()
    const { run: retyped }: { run(): void } = root.port
    retyped()
  `)
  expect(paths).toEqual([['run'], ['run'], ['port', 'run'], ['run']])
  const port = snapshot.declarations.find(item => item.name === 'Port')
  const run = port && snapshot.membersOf(port.id)[0]
  expect(run).toBeDefined()
  expect(snapshot.calls.slice(0, 2).map(site => site.target)).toEqual([run?.id, run?.id])
  expect(snapshot.calls.slice(2).map(site => site.target)).not.toContain(run?.id)
})

it('keeps member paths separate from unsupported binding syntax and cyclic initializer references', () => {
  const { paths } = scan(`
    interface Port { open(): void }
    interface Root { port: Port; other: Port }
    function work(root: Root, fallback: Port, key: 'port' | 'other') {
      let { port: mutable } = root
      mutable = fallback; mutable.open()
      const { port: changed = fallback } = root
      changed.open()
      const { port: { open: nested } = fallback } = root
      nested()
      const { ...rest } = root
      rest.port.open()
      const { [key]: mixed } = root
      mixed.open()
      const { port: loop } = next
      const next = loop
      loop.open()
    }
  `)
  expect(paths.slice(0, 3)).toEqual([['open'], ['open'], []])
  expect(paths[3]).toEqual(['port', 'open'])
  expect(paths[4]?.[0]?.split('|').sort()).toEqual(['other', 'port'])
  expect(paths[5]).toEqual([])
})
