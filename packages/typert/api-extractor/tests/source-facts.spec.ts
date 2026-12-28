import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { WorkspaceAnalyzer } from '@deepseek-ai/dsh-typert-generator'
import { API_EXPORT_ENTRIES } from '../src/api-export/index.ts'
import { apiProjection } from '../src/source-facts.ts'
import { apiGraph } from '../src/api-graph.ts'
import { emptyWorkspace, useMemoryWorkspaces } from '../../generator/tests/type-model-workspace.ts'

vi.mock('node:fs', async (importOriginal) => {
  const { memoryFileSystem } = await import('../../generator/tests/type-model-workspace.ts')
  return memoryFileSystem(await importOriginal<typeof import('node:fs')>())
})

useMemoryWorkspaces()

function writer(root: string) {
  return (file: string, value: string | object): void => {
    const path = join(root, file)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value))
  }
}

function workspace(text: string, dependency?: string) {
  const root = emptyWorkspace('source-uses')
  const write = writer(root)
  const pkg = 'packages/fixture-uses'
  write('tsconfig.host.json', { files: [], references: [{ path: `./${pkg}` }] })
  write(`${pkg}/tsconfig.json`, { compilerOptions: { strict: true, types: [] }, include: ['src'] })
  write(`${pkg}/package.json`, { name: '@fixture/uses', exports: './src/index.ts' })
  write(`${pkg}/src/index.ts`, text)
  if (dependency) write(`${pkg}/src/dependency.ts`, dependency)
  return root
}

function collect(text: string, dependency?: string) {
  const root = workspace(text, dependency)
  const [face] = new WorkspaceAnalyzer({ root, faces: ['host'], checkDiagnostics: false }).analyzeSources(apiProjection)
  if (!face) throw new Error('fixture has no Host program')
  return face
}

describe('source facts from the existing Typert checker', () => {
  it('uses the instantiated public surface rather than all members of a type argument', () => {
    const full = collect(`
      interface Worker { run(): void; unrelated(): void }
      type Select<T, K extends keyof T> = { [P in K]: T[P] }
      interface Context { worker: Select<Worker, 'run'>; inline: { execute(): void } }
      function caller(ctx: Context) { ctx.worker.run(); ctx.inline.execute() }
      function other(worker: Worker) { worker.unrelated() }
    `)
    const context = full.declarations.find(d => d.name === 'Context')
    if (!context) throw new Error('missing fixture entry')
    const graph = apiGraph({ ...full, domains: { service: context.id } }, [])
    const names = new Map(graph.declarations.map(d => [d.id, d.name]))
    expect(graph.uses.map(u => names.get(u.target ?? ''))).toEqual(['run', 'execute'])
    expect([...names.values()]).not.toContain('other')
  })

  it('selects checker-visible API members through aliases without promoting generic arguments or sibling methods', () => {
    const full = collect(`
      interface Context { api: API; selected: OnlyRun<Other> }
      interface Original { send(): void; unused(): void }
      interface Other { run(): void; drop(): void }
      type API = Original
      type OnlyRun<T extends Other> = { [K in 'run']: T[K] }
      function work(api: API, selected: OnlyRun<Other>) { api.send(); selected.run() }
      function entry(ctx: Context) { work(ctx.api, ctx.selected) }
      function unrelated(other: Other) { other.drop() }
    `)
    const context = full.declarations.find(d => d.name === 'Context')
    if (!context) throw new Error('missing fixture entry')
    const graph = apiGraph({ ...full, domains: { service: context.id } }, [])
    const names = new Map(graph.declarations.map(d => [d.id, d.name]))
    expect(graph.uses.map(use => names.get(use.target ?? ''))).toEqual(['send', 'run', 'work'])
    expect([...names.values()]).toContain('unused')
    expect([...names.values()]).not.toContain('unrelated')
  })

  it('retains enum values, including implicit and referenced constants, without executing dynamic expressions', () => {
    const signature = (value: number) => {
      const full = collect(`
        const flag = ${String(value)}
        export enum Mode { First = flag, Next, Mask = First | 8, Label = 'one', Dynamic = compute() }
        declare function compute(): number
        interface Context { service: Service }
        interface Service { select(mode: Mode): void }
      `)
      const context = full.declarations.find(item => item.name === 'Context')
      if (!context) throw new Error('missing fixture entry')
      const graph = apiGraph({ ...full, domains: { service: context.id } }, [])
      return graph.declarations.find(d => d.name === 'Mode')?.signature
    }
    expect(signature(1)).toBe('enum Mode { First = 1, Next = 2, Mask = 9, Label = "one", Dynamic = compute() }')
    expect(signature(2)).toBe('enum Mode { First = 2, Next = 3, Mask = 10, Label = "one", Dynamic = compute() }')
    const other = collect('export const enum Phase { Start, End }\nexport declare enum External { Unknown }')
    const enums = other.declarations.filter(d => d.kind === 'type')
    expect(enums.map(d => d.signature)).toEqual(['const enum Phase { Start = 0, End = 1 }', 'enum External { Unknown }'])
    expect(other.declarations.filter(d => d.owner === enums[0]?.id).map(d => d.signature)).toEqual(['Start = 0', 'End = 1'])
    const dynamic = collect('export enum Policy { Limit = (() => { throw new Error("do not export") })() }')
    expect(dynamic.declarations[0]?.signature).toBe('enum Policy { Limit = <computed> }')
    const scoped = collect('export enum Flag { /** Enabled. */ On = 1 }\nexport type Enabled = Flag.On')
    const flag = scoped.declarations.find(item => item.name === 'Flag')
    expect(scoped.declarations.find(item => item.name === 'Enabled')?.typeRefs).toEqual([flag?.id])
    expect(scoped.declarations.find(item => item.name === 'On')).toMatchObject({ owner: flag?.id, static: true, signature: 'On = 1' })
  })

  it('uses the unique symbol declaration, not its checker number or import alias, for members and calls', () => {
    const scan = (noise: string, alias: string) => {
      const root = emptyWorkspace('symbol-keys'), write = writer(root), dir = 'packages/keys'
      write('tsconfig.host.json', { files: [], references: [{ path: `./${dir}` }] })
      write(`${dir}/tsconfig.json`, { compilerOptions: { strict: true, types: [] }, include: ['src'] })
      write(`${dir}/package.json`, { name: '@fixture/keys', exports: './src/index.ts' })
      for (const source of ['left', 'right']) write(`${dir}/src/${source}.ts`, 'export declare const own: unique symbol')
      write(`${dir}/src/index.ts`, `
        import { own as ${alias} } from './left'
        import { own as other } from './right'
        ${noise}
        export interface Port { [${alias}](): void; [other](): void; 'task@42'(): void }
        export type Inline = { [${alias}](): void }
        export function call(p: Port, i: Inline) { p[${alias}](); p[other](); i[${alias}](); p['task@42']() }
      `)
      const [face] = new WorkspaceAnalyzer({ root, faces: ['host'], checkDiagnostics: false })
        .analyzeSources(apiProjection)
      if (!face) throw new Error('missing Host Program')
      const members = face.declarations.filter(d => d.kind === 'member')
      const ids = members.map(d => d.id)
      const targets = face.uses.filter(u => u.container?.endsWith('#call')).map(u => u.target)
      expect(new Set(ids).size).toBe(4)
      expect(ids[0] && decodeURIComponent(ids[0])).toContain('left.ts#own')
      expect(ids[1] && decodeURIComponent(ids[1])).toContain('right.ts#own')
      expect(targets).toEqual([ids[0], ids[1], ids[3], ids[2]])
      expect(members[2]?.name).toBe('task@42')
      expect(JSON.stringify(face)).not.toMatch(/__@\w+@\d+/u)
      return { ids, targets, names: members.map(d => d.name) }
    }
    const baseline = scan('', 'first')
    expect(scan('function unrelated() {} unrelated()', 'renamed')).toEqual(baseline)
  })

  it('distinguishes identically named static keys and keeps callers stable when member order changes', () => {
    const calls = (members: string) => {
      const full = collect(`
        declare class One { static readonly init: unique symbol }
        declare class Two { static readonly init: unique symbol }
        interface Service { ${members} }
        export function call(s: Service) { s[One.init](); s[Two.init]() }
      `)
      return full.uses.map(use => use.target)
    }
    const targets = calls('[One.init](): void; [Two.init](): void')
    expect(targets).toHaveLength(2)
    expect(targets[0]).not.toBe(targets[1])
    expect(calls('[Two.init](): void; [One.init](): void')).toEqual(targets)
  })

  it('follows calls through a mapped service member even when the receiver is a parameter', () => {
    const full = collect(`
      type Methods<K extends string, V> = { [P in K]: V }
      type Write = (msg: string) => void
      interface Writer extends Methods<'warn' | 'info', Write> {}
      interface Context { writer: Writer }
      function notify(logger: Writer) { logger.warn('a') }
      function use(ctx: Context) { notify(ctx.writer) }
    `)
    const context = full.declarations.find(d => d.name === 'Context')
    if (!context) throw new Error('missing fixture entry')
    const graph = apiGraph({ ...full, domains: { service: context.id } }, [])
    const names = new Map(graph.declarations.map(item => [item.id, item.name]))
    expect(graph.uses.map(use => names.get(use.target ?? ''))).toEqual(['warn', 'notify'])
    expect(names.get(graph.uses[0]?.signatureTarget ?? '')).toBe('Write')
    const mapped = graph.declarations.filter(item => item.mapped)
    expect(mapped.map(item => item.name).sort()).toEqual(['info', 'warn'])
    expect(mapped.every(item => item.callable && names.get(item.owner ?? '') === 'Writer')).toBe(true)
  })

  it('does not infer a member from a shared signature, even when TypeScript collapses the union of callees', () => {
    const full = collect(`
      type Task = (s: string) => void
      interface Api { save: Task; load: Task }
      interface Context { api: Api }
      interface Other { save: Task }
      function use(ctx: Context, name: 'save' | 'load', port: Api | Other) {
        ctx.api.save('x'); ctx.api['load']('y')
        const save = ctx.api.save; save('z')
        ctx.api[name]('x'); port.save('y')
      }
      function ordinary(fn: Task) { fn('ignore') }
    `)
    const id = (name: string, owner?: string) => full.declarations.find(d => d.name === name
      && (owner === undefined || full.declarations.some(x => x.name === owner && x.id === d.owner)))?.id
    const service = id('Context'), apiSave = id('save', 'Api'), apiLoad = id('load', 'Api')
    if (!service || !apiSave || !apiLoad) throw new Error('Missing service fixture')
    const graph = apiGraph({ ...full, domains: { service } }, [])
    expect(graph.uses.map(use => use.target)).toEqual([apiSave, apiLoad, apiSave, undefined, undefined, undefined])
    expect(graph.uses[3]?.candidates).toEqual([apiLoad, apiSave])
    expect(graph.uses[4]?.candidates).toEqual([apiSave, id('save', 'Other')])
    expect(graph.uses.map(use => use.signatureTarget)).toEqual(Array(6).fill(id('Task')))
    expect(graph.declarations.some(item => item.name === 'ordinary')).toBe(true)
    expect(full.uses.at(-1)).toMatchObject({ reason: 'unresolved', signatureTarget: id('Task') })
  })

  it('keeps callback signature references separate from their unresolved value targets', () => {
    const full = collect(`
      interface Context { api: Api }
      interface Api { send(): void }
      function deliver(api: Api) { api.send() }
      function work(api: Api, cb: Api['send'], fn: typeof deliver) {
        const alias = cb
        cb(); alias(); fn(api)
      }
      function unrelated(api: Api) { work(api, () => {}, () => {}) }
      function entry(api: Api) { const call = deliver; call(api) }
    `)
    const { snapshot } = full
    const id = (name: string) => full.declarations.find(item => item.name === name)?.id
    const service = id('Context'), send = id('send'), deliver = id('deliver')
    if (!service || !send || !deliver) throw new Error('Missing API declarations')
    expect(snapshot.callersOf(send).map(call => call.container)).toEqual([deliver])
    expect(snapshot.callersOf(deliver).map(call => call.container)).toEqual([id('entry')])
    const callbacks = snapshot.calls.filter(call => call.container === id('work'))
    expect(callbacks.map(call => [call.reason, call.signatureTarget])).toEqual([
      ['unresolved', send], ['unresolved', send], ['unresolved', deliver],
    ])
    const graph = apiGraph({ ...full, domains: { service } }, [])
    expect(graph.uses.map(use => use.target)).toEqual([send, undefined, undefined, undefined, id('work'), deliver])
    expect(graph.declarations.map(item => item.name)).toContain('unrelated')
  })

  it.each([
    { name: 'named functions', source: `function one(ctx: Context): string { ctx.api.send(); return 'one' }
      function two(ctx: Context): number { ctx.api.cancel(); return 2 }`, annotation: '', assertion: '' },
    { name: 'identical function signatures', source: `function one(ctx: Context): string { ctx.api.send(); return 'one' }
      function two(ctx: Context): string { ctx.api.cancel(); return 'two' }`, annotation: ': typeof one | typeof two',
    assertion: ' as typeof one | typeof two' },
    { name: 'arrow function owners', source: `const one = (ctx: Context): string => { ctx.api.send(); return 'one' }
      const two = (ctx: Context): number => { ctx.api.cancel(); return 2 }`, annotation: '', assertion: '' },
  ])('keeps upstream API-map calls through direct unions of $name', ({ source, annotation, assertion }) => {
    const full = collect(`
      interface Context { api: { send(): void; cancel(): void } }
      ${source}
      function entry(ctx: Context, flag: boolean) {
        const selected${annotation} = flag ? one : two
        selected(ctx)
        ;((flag ? one : two)${assertion})(ctx)
      }
      function start(ctx: Context, flag: boolean) { entry(ctx, flag) }
      function decoy(ctx: Context): string { return 'decoy' }
      function other(ctx: Context): number { return 0 }
      function unrelated(ctx: Context, flag: boolean) { (flag ? decoy : other)(ctx) }
    `)
    const id = (name: string) => full.declarations.find(item => item.name === name)?.id
    const service = id('Context'), one = id('one'), two = id('two')
    if (!service || !one || !two) throw new Error('Missing direct union fixture')
    const graph = apiGraph({ ...full, domains: { service } }, [])
    const name = (id?: string) => full.snapshot.declaration(id ?? '')?.name
    expect(graph.uses.map(use => [name(use.container), name(use.target), use.candidates, use.signatureTarget])).toEqual([
      ['one', 'send', undefined, undefined], ['two', 'cancel', undefined, undefined],
      ['entry', undefined, [one, two].sort(), undefined], ['entry', undefined, [one, two].sort(), undefined],
      ['start', 'entry', undefined, undefined],
    ])
    expect(graph.declarations.map(item => item.name)).toEqual(expect.arrayContaining(['one', 'two', 'entry', 'start']))
    expect(graph.declarations.some(item => ['decoy', 'other', 'unrelated'].includes(item.name))).toBe(false)
  })

  it('records signature sources without inventing value targets for callable parameters and returned functions', () => {
    const { snapshot } = collect(`
      interface Api { send(): void; cancel(): void }
      class Job { constructor() {} }
      declare function lookup(): Api['send']
      function work(cb: Api['send' | 'cancel'], ctor: typeof Job) { cb(); lookup()(); new ctor() }
    `)
    const names = (id?: string) => id && snapshot.declaration(id)?.name
    expect(snapshot.calls.map(call => [names(call.target), names(call.signatureTarget), call.reason, call.candidates])).toEqual([
      [undefined, undefined, 'unresolved', undefined],
      [undefined, 'send', 'unresolved', undefined],
      ['lookup', undefined, undefined, undefined],
      [undefined, 'constructor', 'unresolved', undefined],
    ])
  })

  it.each([
    { name: 'anonymous explicit', local: '', member: 'constructor() { ctx.api.send() }', target: 'constructor' },
    { name: 'anonymous implicit', local: '', member: 'value = ctx.api.send()', target: 'Worker' },
    { name: 'named explicit', local: 'Inner', member: 'constructor() { ctx.api.send() }', target: 'constructor' },
    { name: 'named implicit', local: 'Inner', member: 'value = ctx.api.send()', target: 'Inner' },
  ])('keeps constructor calls and field references distinct in a $name const class expression', ({ local, member, target }) => {
    const full = collect(`
      interface Context { api: { send(): void } }
      declare const ctx: Context
      export const Worker = (class ${local} { ${member} })
      const Alias = Worker
      function entry() { new Worker(); new Alias() }
      function caller() { entry() }
    `)
    const service = full.declarations.find(item => item.name === 'Context')?.id
    if (!service) throw new Error('Missing context')
    const graph = apiGraph({ ...full, domains: { service } }, [])
    const name = (id?: string) => full.snapshot.declaration(id ?? '')?.name
    if (member.startsWith('constructor')) {
      expect(graph.uses.map(use => [name(use.container), name(use.target)])).toEqual([
        [target, 'send'], ['entry', target], ['entry', target], ['caller', 'entry'],
      ])
    } else {
      expect(graph.uses.map(use => [name(use.container), name(use.target)])).toEqual([['value', 'send']])
    }
    const owner = full.declarations.find(item => item.form === 'class' && item.name === (local || 'Worker'))
    expect(owner?.signature).toBe(`class ${local || 'Worker'}`)
    expect(full.uses.filter(use => use.kind === 'new').map(use => name(use.target))).toEqual([target, target])
    expect(full.declarations.some(item => item.kind === 'function' && item.name === 'Worker')).toBe(false)
  })

  it.each([
    { name: 'anonymous explicit', local: '', member: 'constructor() { ctx.api.send() }' },
    { name: 'anonymous implicit', local: '', member: 'value = ctx.api.send()' },
    { name: 'named explicit', local: 'Inner', member: 'constructor() { ctx.api.send() }' },
    { name: 'named implicit', local: 'Inner', member: 'value = ctx.api.send()' },
  ])('keeps source heritage separate from field references in an inherited $name const class expression', ({ local, member }) => {
    const full = collect(`
      interface Context { api: { send(): void } }
      declare const ctx: Context
      export const Base = (class ${local} { ${member} })
      const Alias = Base
      class Derived extends Base {}
      class ViaAlias extends Alias {}
      function entry() { new Derived(); new ViaAlias() }
      function caller() { entry() }
    `)
    const service = full.declarations.find(item => item.name === 'Context')?.id
    const base = full.declarations.find(item => item.form === 'class' && item.name === (local || 'Base'))
    if (!service || !base) throw new Error('Missing context or base')
    const target = full.snapshot.membersOf(base.id).find(item => item.kind === 'constructor') ?? base
    const graph = apiGraph({ ...full, domains: { service } }, [])
    const name = (id?: string) => full.snapshot.declaration(id ?? '')?.name
    if (member.startsWith('constructor')) {
      expect(graph.uses.map(use => [name(use.container), name(use.target)])).toEqual([
        [target.name, 'send'], ['entry', 'Derived'], ['entry', 'ViaAlias'], ['caller', 'entry'],
      ])
    } else {
      expect(graph.uses.map(use => [name(use.container), name(use.target)])).toEqual([['value', 'send']])
    }
    expect(full.snapshot.inheritedConstructionsOf(target.id).map(use => name(use.container))).toEqual(['entry', 'entry'])
    for (const name of ['Derived', 'ViaAlias']) {
      expect(full.declarations.find(item => item.name === name)?.heritage).toEqual([{ kind: 'extends', target: base.id }])
    }
  })

  it('binds imported and local values, destructured members and narrowed receivers independently of their signatures', () => {
    const { snapshot } = collect(`
      import { original as imported } from './dependency'
      interface Api { kind: 'api'; send(): void }
      interface Other { kind: 'other'; send(): void }
      function work({ send: dispatch }: Api, port: Api | Other) {
        const typed: Api['send'] = () => {}
        const alias: Api['send'] = imported
        imported(); alias(); typed(); dispatch()
        if (port.kind === 'api') { const { send } = port; send(); port['send']() }
      }
    `, 'export declare function original(): void')
    const id = (name: string) => snapshot.declarations.find(item => item.name === name)?.id
    const original = id('original'), send = id('send'), typed = id('typed')
    if (!original || !send || !typed) throw new Error('Missing call targets')
    expect(snapshot.calls.map(call => call.target)).toEqual([original, original, typed, send, send, send])
    expect(snapshot.calls.slice(1, 3).map(call => call.signatureTarget)).toEqual([send, send])
  })

  it('distinguishes a local wrapper from the API member that supplies its signature', () => {
    const full = collect(`
      interface Api { send(): void }
      interface Context { api: Api }
      interface Facade { submit: Api['send'] }
      function use(face: Facade) { face.submit() }
      function upstream(face: Facade) { use(face) }
      function deliver(api: Api) { api.send() }
    `)
    const id = (name: string) => full.declarations.find(d => d.name === name)?.id
    const service = id('Context')
    if (!service) throw new Error('Missing fixture Context')
    const graph = apiGraph({ ...full, domains: { service } }, [])
    expect(graph.uses).toMatchObject([
      { container: id('use'), target: id('submit'), signatureTarget: id('send') },
      { container: id('upstream'), target: id('use') },
      { container: id('deliver'), target: id('send') },
    ])
    expect(graph.uses.filter(use => use.target === id('send'))).toHaveLength(1)
    expect(graph.declarations.some(item => item.name === 'upstream')).toBe(true)
  })

  it('keeps an implemented service interface as a callable entry alongside the implementation', () => {
    const full = collect(`
      interface Port { send(): void }
      export class Worker implements Port { send() {} }
      interface Context { worker: Worker }
      function use(p: Port, w: Worker) { p.send(); w.send() }
    `)
    const service = full.declarations.find(d => d.name === 'Context')?.id
    if (!service) throw new Error('Missing fixture Context')
    const graph = apiGraph({ ...full, domains: { service } }, [])
    const byId = new Map(graph.declarations.map(item => [item.id, item]))
    expect(graph.uses.map(use => byId.get(byId.get(use.target ?? '')?.owner ?? '')?.name)).toEqual(['Port', 'Worker'])
  })

  it('follows nested services through cycles and distinct instantiations, excluding method inputs and outputs', () => {
    const full = collect(`
      interface Store { get(): void }
      interface Lookup { query(): void }
      interface Unrelated { hidden(): void }
      interface Group<T> { current: T; parent: Context; next: Group<T[]> }
      interface Registry { local: Group<Store>; lookup: Group<Lookup>; accept(p: Unrelated): Unrelated }
      interface Context { registry: Registry }
      function direct(ctx: Context) { ctx.registry.local.current.get() }
      function indirect(store: Store) { store.get() }
      function entry(ctx: Context) { indirect(ctx.registry.local.current) }
      function second(ctx: Context) { ctx.registry.lookup.current.query() }
      function unrelated(u: Unrelated) { u.hidden() }
    `)
    const service = full.declarations.find(item => item.name === 'Context')?.id
    if (!service) throw new Error('Missing service fixture')
    const graph = apiGraph({ ...full, domains: { service } }, [])
    const names = new Map(graph.declarations.map(item => [item.id, item.name]))
    expect(graph.uses.map(use => names.get(use.target ?? ''))).toEqual(['get', 'get', 'indirect', 'query'])
    expect([...names.values()]).toContain('Unrelated')
    expect([...names.values()]).not.toContain('unrelated')
  })

  it('keeps every incoming path through callable properties, including aliases, but not unrelated callback parameters', () => {
    const full = collect(`
      interface Context { api: Api }
      interface Run { (input: string): void }
      type OptionalRun = (value: number) => void
      type Other = () => void
      interface Api { run: Run; optional?: OptionalRun; accept(fn: Other): void }
      function leaf(api: Api) { api.run('one'); api.optional?.(1) }
      function a(api: Api) { leaf(api) }
      function b(api: Api) { leaf(api) }
      function isolated(fn: Other) { fn() }
    `)
    const context = full.declarations.find(item => item.name === 'Context')
    if (!context) throw new Error('missing fixture entry')
    const graph = apiGraph({ ...full, domains: { service: context.id } }, [])
    const names = new Map(graph.declarations.map(item => [item.id, item.name]))
    expect(graph.uses.map(use => [names.get(use.container ?? ''), names.get(use.target ?? '')])).toEqual([
      ['leaf', 'run'], ['leaf', 'optional'], ['a', 'leaf'], ['b', 'leaf'],
    ])
    expect(graph.uses.slice(0, 2).map(use => names.get(use.signatureTarget ?? ''))).toEqual(['Run', 'OptionalRun'])
    expect([...names.values()]).not.toContain('isolated')
  })

  it('keeps upstream calls through reused functions only on the selected object members', () => {
    const full = collect(`
      function run(): void {}
      class Api { nested = { run, child: { run: run } } }
      interface Context { api: Api }
      function work(ctx: Context) { ctx.api.nested.run(); ctx.api.nested.child.run() }
      function start(ctx: Context) { work(ctx) }
      function unrelated() { const other = { run }; other.run(); run() }
    `)
    const service = full.declarations.find(item => item.name === 'Context')?.id
    if (!service) throw new Error('Missing fixture Context')
    const graph = apiGraph({ ...full, domains: { service } }, [])
    const byId = new Map(graph.declarations.map(item => [item.id, item]))
    const fn = graph.declarations.find(item => item.kind === 'function' && item.name === 'run')
    expect(fn).toBeDefined()
    expect(graph.uses.map((use) => {
      const target = byId.get(use.target ?? '')
      return [byId.get(use.container ?? '')?.name, byId.get(target?.parent ?? '')?.name, target?.name, use.signatureTarget]
    })).toEqual([['work', 'nested', 'run', fn?.id], ['work', 'child', 'run', fn?.id], ['start', undefined, 'work', undefined]])
    expect(graph.declarations.some(item => item.name === 'unrelated')).toBe(false)
  })

  it('retains source-initialized helper aliases independently of writes and borrowed signatures', () => {
    const full = collect(`
      interface Context { api: { run(): void } }
      function helper(ctx: Context) { ctx.api.run() }
      const alias = helper
      const funcs = { helper, renamed: (alias as (ctx: Context) => void), unused: helper }
      function entry(ctx: Context) { funcs.helper(ctx); funcs.renamed(ctx) }
      function start(ctx: Context) { entry(ctx) }
      function borrowed(ctx: Context, cb: typeof helper) { const box = { cb }; box.cb(ctx) }
      const changed = { helper }
      changed.helper = () => {}
      function unrelated(ctx: Context) { changed.helper(ctx) }
    `)
    const service = full.declarations.find(item => item.name === 'Context')?.id
    const helper = full.declarations.find(item => item.name === 'helper' && item.kind === 'function')
    if (!service || !helper) throw new Error('Missing fixture declarations')
    const graph = apiGraph({ ...full, domains: { service } }, [])
    const name = (id?: string) => full.snapshot.declaration(id ?? '')?.name
    expect(graph.uses.map(use => [name(use.container), name(use.target)])).toEqual([
      ['helper', 'run'], ['entry', 'helper'], ['entry', 'renamed'], ['start', 'entry'],
      ['borrowed', 'cb'], ['unrelated', 'helper'],
    ])
    expect(graph.uses[1]?.target).not.toBe(helper.id)
    expect(full.snapshot.callersOf(helper.id)).toEqual([])
    expect(graph.declarations.map(item => item.name)).toEqual(expect.arrayContaining(['borrowed', 'unrelated']))
    expect(graph.declarations.some(d => d.name === 'unused')).toBe(false)
    const borrowed = graph.uses.find(use => name(use.container) === 'borrowed')
    expect(borrowed?.target).not.toBe(helper.id)
    expect(borrowed?.signatureTarget).toBe(helper.id)
  })

  it.each([
    { owner: 'variable', source: `const helper = (((ctx: Context) => ctx.api.run()) satisfies (ctx: Context) => string)
      const helperSource = helper` },
    { owner: 'object property', source: `const original = { helper: ((function (ctx: Context) { return ctx.api.run() })!) }
      const helperSource = original.helper` },
    { owner: 'class field', source: `class Helpers { helper = (((ctx: Context) => ctx.api.run()) satisfies (ctx: Context) => string) }
      const helperSource = new Helpers().helper` },
  ])('retains forwarded $owner function sources and their upstream calls in the API map', ({ source }) => {
    const full = collect(`
      export {}
      interface Context { api: { run(): string } }
      declare const flag: boolean
      ${source}
      const noop = (ctx: Context): number => 0
      function factory() { return helperSource }
      const funcs = { conditional: flag ? helperSource : noop, short: flag && helperSource || noop, factory: factory() }
      function entry(ctx: Context) { funcs.conditional(ctx); funcs.short(ctx); funcs.factory(ctx) }
      function start(ctx: Context) { entry(ctx) }
      const decoy = (ctx: Context): number => 1
      const other = { conditional: flag ? decoy : noop }
      function unrelated(ctx: Context) { other.conditional(ctx) }
      function borrowed(ordinary = ((ctx: Context) => ctx.api.run())) {
        const box = { borrowed: flag ? ordinary : noop }
        box.borrowed({} as Context)
      }
    `)
    const service = full.declarations.find(item => item.name === 'Context')?.id
    const helper = full.declarations.find(item => item.name === 'helper')
    const borrowed = full.declarations.find(item => item.name === 'borrowed' && item.kind === 'function')
    const entry = full.declarations.find(item => item.name === 'entry')
    const forwarded = full.uses.filter(use => use.container === entry?.id).flatMap((use) => {
      const item = full.snapshot.declaration(use.target ?? '')
      return item ? [item] : []
    })
    if (!service || !helper || !borrowed || forwarded.length !== 3) throw new Error('Missing forwarded function fixture')
    const finalMap = apiGraph({ ...full, domains: { service } }, [])
    const name = (id?: string) => full.snapshot.declaration(id ?? '')?.name
    expect(finalMap.uses.map(use => [name(use.container), name(use.target)])).toEqual([
      ['helper', 'run'], ['entry', 'conditional'], ['entry', 'short'], ['entry', 'factory'], ['start', 'entry'],
      ['borrowed', 'run'],
    ])
    expect(full.snapshot.aliasesOf(helper.id)).toEqual(forwarded.map(item => item.id))
    expect(full.snapshot.aliasesOf(borrowed.id)).toEqual([])
    expect(full.declarations.some(item => item.name === 'ordinary')).toBe(false)
    expect(finalMap.uses.filter(use => name(use.container) === 'entry').map(use => use.target)).toEqual(forwarded.map(item => item.id))
    expect(finalMap.uses.find(use => name(use.target) === 'factory')?.signatureTarget).toBe(helper.id)
    expect(forwarded.every(item => item.id !== helper.id)).toBe(true)
    expect(finalMap.declarations.some(item => item.name === 'unrelated' || item.name === 'decoy')).toBe(false)
  })

  it('keeps callable property initializers and function bodies on their lexical members', () => {
    const full = collect(`
      interface Context { subscribe(): () => void; notify(): void }
      function create(ctx: Context) {
        return { nested: { stop: ctx.subscribe(), send: (() => ctx.notify()) satisfies () => void } }
      }
      function start(ctx: Context) { create(ctx) }
    `)
    const service = full.declarations.find(item => item.name === 'Context')?.id
    if (!service) throw new Error('Missing fixture Context')
    const graph = apiGraph({ ...full, domains: { service } }, [])
    const names = new Map(graph.declarations.map(item => [item.id, item.name]))
    expect(graph.uses.map(use => [names.get(use.container ?? ''), names.get(use.target ?? '')])).toEqual([
      ['stop', 'subscribe'], ['send', 'notify'],
    ])
  })

  it('walks inherited calls introduced by a later merged declaration exactly once', () => {
    const full = collect(`
      interface Context { api: Api }
      interface Parent { send(): void }
      interface Api {}
      interface Api extends Parent {}
      interface Api extends Parent {}
      function call(api: Api) { api.send() }
      function entry(api: Api) { call(api) }
    `)
    const context = full.declarations.find(item => item.name === 'Context')
    if (!context) throw new Error('missing fixture entry')
    const graph = apiGraph({ ...full, domains: { service: context.id } }, [])
    expect(graph.declarations.find(item => item.name === 'Api')?.heritage).toHaveLength(1)
    expect(graph.uses.map(use => graph.declarations.find(d => d.id === use.target)?.name)).toEqual(['send', 'call'])
  })

  it('separates listener enumeration from callback dispatch and checks the receiver of a service call', () => {
    const root = emptyWorkspace('service-sites'), write = writer(root)
    const projects = ['packages/fixture', 'packages/typert/api-extractor']
    write('tsconfig.host.json', { compilerOptions: { module: 'ESNext', moduleResolution: 'Bundler', types: [] },
      files: [], references: projects.map(path => ({ path: `./${path}` })) })
    for (const pkg of projects) {
      write(`${pkg}/package.json`, { name: `@fixture/${pkg.split('/').at(-1)}`, exports: './src/index.ts' })
      write(`${pkg}/tsconfig.json`, { include: ['src'] })
    }
    write(API_EXPORT_ENTRIES.host, "export type { Context as SERVICE, Bus as EVENT_SERVICE } from '../../../../fixture/src/index'")
    write('packages/fixture/src/index.ts', `
      export interface Context {}
      export interface Bus { dispatch(mode: string, args: string[]): (() => void)[] }
      export interface Worker { run(): void }
      declare module './index' { interface Context { worker: Worker } }
      export function use(ctx: Context, other: { worker: Worker }, bus: Bus) {
        ctx.worker.run(); other.worker.run()
        bus.dispatch('emit', ['count']).length
        for (const cb of bus.dispatch('emit', ['changed'])) cb()
      }`)
    const [facts] = new WorkspaceAnalyzer({ root, faces: ['host'], checkDiagnostics: false }).analyzeSources(apiProjection)
    const marks = facts?.uses.flatMap(use => use.marks ?? []) ?? []
    expect(marks.map(mark => [mark.role, mark.key])).toEqual([
      ['read', 'worker'], ['enumerate', 'count'], ['enumerate', 'changed'], ['manualDispatch', 'changed'],
    ])
    expect(marks[3]?.origin).toEqual(facts?.uses.find(u => u.marks?.[0] === marks[2])?.at)
    expect(marks[3]?.namedAt?.line).toBe(9)
  })

  it('round-trips quoted API member names and their parameter types through the TypeScript checker', () => {
    const full = collect(String.raw`
      export interface Context { events: Events; service: Service }
      interface Payload { id: string }
      interface Events {
        'session/event'(this: Payload, ...args: Payload[]): void
        readonly "job/kill"?: (request: Payload) => void
        'say\'hi\\there'?: Payload
        42: Payload
      }
      class Service {
        async 'run.task'(input: Payload, ...rest: Payload[]): Promise<Payload> { return input }
        readonly 'result-label'?: Payload
        nested = { 'echo/value': (input: Payload): Payload => input }
      }
    `)
    const service = full.declarations.find(item => item.name === 'Context')?.id
    if (!service) throw new Error('Missing service fixture')
    const graph = apiGraph({ ...full, domains: { service } }, [])
    const keys = ['session/event', 'job/kill', "say'hi\\there", '42', 'run.task', 'result-label', 'echo/value']
    const signatures = keys.map((key) => {
      const item = graph.declarations.find(d => d.name === key)
      if (!item?.signature) throw new Error(`Missing signature for ${key}`)
      const { signature } = item
      const links = item.signatureLinks?.map(link => signature.slice(link.start, link.end))
      expect(links).toEqual(signature.match(/Payload/g))
      return signature
    })
    const root = workspace(`interface Payload { id: string }\nexport interface Published {\n${signatures.join('\n')}\n}`)
    const [result] = new WorkspaceAnalyzer({ root, faces: ['host'] }).analyzeSources()
    const published = result?.declarations.find(d => d.name === 'Published')
    if (!result || !published) throw new Error('Missing published interface')
    expect(result.membersOf(published.id).map(item => item.name)).toEqual(keys)
  })

  it('links the exact printed type tokens across generics, overloads and nested signatures', () => {
    const { declarations } = collect(`
      interface Cause {}
      interface Options<T> {}
      interface Agent {
        cancel(Cause: Cause, options?: Options<Cause>): void
        cancel(Cause: Cause, options?: Options<Cause>): void
        cancel<T extends Cause>(arg: '🔍 Cause' | T, cb: (Cause: T) => Cause): Options<T>
        local<Cause>(value: Cause): Cause
      }
    `)
    const item = (name: string) => declarations.find(d => d.name === name)
    const cancel = item('cancel')
    const signature = 'cancel(Cause: Cause, options?: Options<Cause>): void\n'
      + "cancel<T extends Cause>(arg: '🔍 Cause' | T, cb: (Cause: T) => Cause): Options<T>"
    expect(cancel?.signature).toBe(signature)
    expect(cancel?.typeRefs).toEqual([item('Cause')?.id, item('Options')?.id])
    expect(cancel?.signatureLinks?.map(({ start, end, target }) => [start, signature.slice(start, end), target])).toEqual([
      [signature.indexOf(': Cause') + 2, 'Cause', item('Cause')?.id],
      [signature.indexOf('Options'), 'Options', item('Options')?.id],
      [signature.indexOf('<Cause>') + 1, 'Cause', item('Cause')?.id],
      [signature.indexOf('extends Cause') + 8, 'Cause', item('Cause')?.id],
      [signature.lastIndexOf('Cause'), 'Cause', item('Cause')?.id],
      [signature.lastIndexOf('Options'), 'Options', item('Options')?.id],
    ])
    expect(item('local')?.signatureLinks).toBeUndefined()
  })

  it.each(['class', 'arrow', 'function'])('omits executable bodies from %s expressions in an API heritage clause', (form) => {
    const read = (result: string) => {
      const base = `class { value(): string { return '${result}' } }`
      let expression = base
      if (form === 'arrow') expression = `(() => ${base})()`
      if (form === 'function') expression = `(function () { return ${base} })()`
      const full = collect(`
        interface Context { api: Api }
        interface Contract { value(): string }
        class Api extends (${expression}) implements Contract { own(): void {} }
      `)
      const service = full.declarations.find(item => item.name === 'Context')?.id
      if (!service) throw new Error('Missing service fixture')
      const graph = apiGraph({ ...full, domains: { service } }, [])
      const api = graph.declarations.find(item => item.name === 'Api')
      const contract = graph.declarations.find(item => item.name === 'Contract')
      if (!api?.signature || !contract) throw new Error('Missing API heritage fixture')
      expect(api.signature).toBe('class Api extends <computed> implements Contract')
      expect(api.typeRefs).toEqual([contract.id])
      expect(api.signatureLinks?.map(link => [api.signature?.slice(link.start, link.end), link.target])).toEqual([
        ['Contract', contract.id],
      ])
      expect(JSON.stringify(graph.declarations)).not.toContain(result)
      return api.signature
    }
    expect(read('implementation-one')).toBe(read('implementation-two'))
  })

  it('preserves ordinary heritage and function-type arguments with their type links', () => {
    const full = collect(`
      interface Context { api: Api }
      interface Payload { value: string }
      class Base<T> {}
      interface Contract<T> {}
      class Api extends Base<() => Payload> implements Contract<(v: Payload) => Payload> {}
    `)
    const service = full.declarations.find(item => item.name === 'Context')?.id
    if (!service) throw new Error('Missing service fixture')
    const graph = apiGraph({ ...full, domains: { service } }, [])
    const api = graph.declarations.find(item => item.name === 'Api')
    const byName = new Map(graph.declarations.map(item => [item.name, item.id]))
    expect(api?.signature).toBe('class Api extends Base<() => Payload> implements Contract<(v: Payload) => Payload>')
    expect(api?.typeRefs).toEqual(['Base', 'Payload', 'Contract'].map(name => byName.get(name)))
    expect(api?.signatureLinks?.map(link => [api.signature?.slice(link.start, link.end), link.target])).toEqual(
      ['Base', 'Payload', 'Contract', 'Payload', 'Payload'].map(name => [name, byName.get(name)]),
    )
  })

  it.each([
    '(x: Input): Output => ({ result: x.value })',
    'function (x: Input): Output { return { result: x.value } }',
  ])('prints the signature and type links of a parameter property defaulted to %s', (initializer) => {
    const full = collect(`
      interface Input { value: string }
      interface Output { result: string }
      export class Worker { constructor(public task = ${initializer}, ordinary = ${initializer}) {} }
      interface Context { worker: Worker }
      function entry(ctx: Context) { ctx.worker.task({ value: 'input' }) }
    `)
    const service = full.declarations.find(item => item.name === 'Context')?.id
    if (!service) throw new Error('Missing context')
    const graph = apiGraph({ ...full, domains: { service } }, [])
    const task = graph.declarations.find(item => item.name === 'task')
    const ids = ['Input', 'Output'].map(name => graph.declarations.find(item => item.name === name)?.id)
    expect(task?.signature).toBe('task(x: Input): Output')
    expect(ids.every(id => id !== undefined)).toBe(true)
    expect(task?.typeRefs).toEqual(ids)
    expect(task?.signatureLinks?.map(link => [task.signature?.slice(link.start, link.end), link.target])).toEqual([
      ['Input', ids[0]], ['Output', ids[1]],
    ])
    expect(full.declarations.some(item => item.name === 'ordinary')).toBe(false)
  })

  it('keeps the type and value meanings of one symbol separate across overloads', () => {
    const facts = collect(`
      export type Brand = string & { badge: true }
      export function Brand(value: string): Brand
      export function Brand(value: string) { return value as Brand }
      export function use(value: Brand): Brand { return Brand(value) }
    `)
    const [type, fn] = facts.declarations.filter(item => item.name === 'Brand')
    expect(type?.kind).toBe('type')
    expect(fn?.kind).toBe('function')
    expect(fn?.parts).toHaveLength(1)
    expect(facts.uses[0]?.target).toBe(fn?.id)
    expect(facts.declarations.find(item => item.name === 'use')?.typeRefs).toEqual([type?.id])
    expect(type?.id).not.toBe(fn?.id)
  })

  it('keeps recursive callers, unused public members and signature dependencies, not sibling implementation calls', () => {
    const full = collect(`
      export interface ServiceMap { api: Service }
      interface Input { first: { path: string }; second: { path: number } }
      type Result = { next?: Result }
      class BodyOnly {}
      class Service {
        /** Runs a request. */
        run(input: Input, retries: number = 12345): Result { new BodyOnly(); return {} }
        unused(): void {}
        private privateHelper() {}
      }
      function unrelated() {}
      function call(s: Service, input: Input) { unrelated(); if (input.first.path) call(s, input); s.run(input) }
      export function start(s: Service, input: Input) { call(s, input) }
    `)
    const id = full.declarations.find(item => item.name === 'ServiceMap')?.id
    if (!id) throw new Error('missing fixture entry')
    const graph = apiGraph({ ...full, domains: { service: id } }, [])
    const byId = new Map(graph.declarations.map(item => [item.id, item]))
    const names = graph.declarations.map(item => item.name)
    expect(names).toEqual(expect.arrayContaining(['Service', 'run', 'unused', 'Input', 'Result', 'call', 'start']))
    for (const name of ['unrelated', 'privateHelper', 'BodyOnly']) expect(names).not.toContain(name)
    expect(graph.uses.map(use => byId.get(use.target ?? '')?.name)).toEqual(['call', 'run', 'call'])
    const run = graph.declarations.find(item => item.name === 'run')
    expect(run?.typeRefs?.map(ref => byId.get(ref)?.name)).toEqual(['Input', 'Result'])
    expect(run?.signature).toBe('run(input: Input, retries?: number): Result')
    expect(run?.doc).toBe('Runs a request.')
    const paths = graph.declarations.filter(d => d.name === 'path')
    expect(paths.map(item => byId.get(item.parent ?? '')?.name)).toEqual(['first', 'second'])
    expect(apiGraph(full, [])).toMatchObject({ declarations: full.declarations, uses: full.uses })
    expect(apiGraph(full, [])).not.toHaveProperty('surface')
  })

  it('retains all union candidates on a path to an API without treating a possible target as a new API', () => {
    const full = collect(`
      interface Context { api: Api }
      class Api { call() {} } class Decoy { call() {} }
      function dispatch(target: Api | Decoy) { target.call() }
      function unrelated(target: Decoy) { target.call() }
    `)
    const context = full.declarations.find(item => item.name === 'Context')
    if (!context) throw new Error('missing fixture entry')
    const graph = apiGraph({ ...full, domains: { service: context.id } }, [])
    expect(graph.uses).toHaveLength(1)
    expect(graph.uses[0]?.reason).toBe('multiple')
    expect(graph.uses[0]?.candidates).toHaveLength(2)
    for (const id of graph.uses[0]?.candidates ?? []) expect(graph.declarations.some(item => item.id === id)).toBe(true)
    expect(graph.declarations.some(item => item.name === 'unrelated')).toBe(false)
  })

  it('distinguishes shadowed functions, nested fields and local bases without splitting merged symbols', () => {
    const scope = (name: string) => `export function ${name}() {
      class Base {} class Child extends Base {}
      function dispatch(x: string): void; function dispatch(x: string) {} dispatch('ok')
    }`
    const face = collect(`${scope('a')}\n${scope('b')}
      export interface Options { left: { path(): void }; right: { path(): void }; run(): void }
      export interface Options { run(x: number): void }
      export class Pair { static call() {} call() {} 'static:call'() {} }
      export function use(o: Options, p: Pair) { o.left.path(); o.right.path(); Pair.call(); p.call(); p['static:call']() }
      export function same() { { const fn = () => 1; fn() } { const fn = () => 2; fn() } }
    `)
    const items = (name: string) => face.declarations.filter(item => item.name === name)
    const pairs = ['dispatch', 'path', 'call', 'fn']
    for (const name of pairs) expect(items(name)).toHaveLength(2)
    expect(items('dispatch').map(item => item.parts?.length)).toEqual([1, 1])
    expect(items('Child').map(item => item.heritage?.[0]?.target)).toEqual(items('Base').map(item => item.id))
    expect(items('run').map(item => item.parts?.length)).toEqual([1])
    const targets = ['dispatch', 'path', 'call', 'static:call', 'fn'].flatMap(name => items(name).map(item => item.id))
    expect(new Set(targets).size).toBe(9)
    expect(face.uses.map(use => use.target)).toEqual(targets)
    const moved = collect(`\n${scope('b')}\n${scope('a')}`)
    expect(moved.declarations.filter(item => item.name === 'dispatch').map(item => item.id)).toEqual(items('dispatch').map(item => item.id).reverse())
  })

  it('merges module augmentations and overloaded members inside each Program, never across faces', () => {
    const root = emptyWorkspace('source-faces'), write = writer(root), pkg = 'packages/fixture-uses'
    write(`${pkg}/package.json`, { name: '@fixture/uses', exports: './src/index.ts' })
    write(`${pkg}/src/index.ts`, 'export interface Port { run(key: string): void }')
    for (const side of ['host', 'client']) {
      write(`tsconfig.${side}.json`, { files: [], references: [{ path: `./${pkg}/tsconfig.${side}.json` }] })
      write(`${pkg}/tsconfig.${side}.json`, { files: ['src/index.ts', `src/${side}.ts`] })
      write(`${pkg}/src/${side}.ts`, `import type { Port as Alias } from './index'
        declare module './index' { interface Port { run(key: number): void; ${side}(): void } }
        export interface Child extends Alias {}
        export function call(p: Alias) { p.run('key'); p.run(1) }`)
    }
    const faces = new WorkspaceAnalyzer({ root, checkDiagnostics: false }).analyzeSources(apiProjection)
    expect(faces).toHaveLength(2)
    for (const { face, declarations, uses } of faces) {
      const port = declarations.find(item => item.name === 'Port')
      expect(port?.parts).toHaveLength(1)
      expect(declarations.find(item => item.name === 'Child')?.heritage?.[0]?.target).toBe(port?.id)
      expect(declarations.find(item => item.name === 'Child')).toMatchObject({
        signature: 'interface Child extends Alias', typeRefs: [port?.id],
        signatureLinks: [{ start: 24, end: 29, target: port?.id }],
      })
      const members = declarations.filter(item => item.owner === port?.id)
      expect(members.map(item => item.name)).toEqual(['run', face])
      expect(members[0]?.parts).toHaveLength(1)
      expect(uses.map(use => use.target)).toEqual([members[0]?.id, members[0]?.id])
    }
  })

  it('links callable interfaces, conditional intersections and inline properties but not nested parameter callbacks', () => {
    const face = collect(`
      export interface Factory { (key: string): void; (key: number): void }
      export type Render<K> = { label: string } & (K extends string ? { (key: K): void } : object)
      export interface Holder { run: { (): void } }
      export function use(factory: Factory, render: Render<'main'>, holder: Holder, cb: { (): void }) {
        const typed: () => void = () => {}; factory(1); render('main'); holder.run(); typed(); cb()
      }
    `)
    const targets = new Map(face.declarations.map(item => [item.id, item.name]))
    expect(face.uses.map(use => use.target ? targets.get(use.target) : use.reason)).toEqual(['unresolved', 'unresolved', 'run', 'typed', 'unresolved'])
    expect(face.uses.slice(0, 2).map(use => targets.get(use.signatureTarget ?? ''))).toEqual(['Factory', 'Render'])
  })

  it('keeps interface, implementation, explicit construction and inherited construction distinct', () => {
    const face = collect([
      'export interface Port { kill(): number }',
      'export class Owner implements Port {',
      '  constructor() { }',
      '  kill(): number { return 1 }',
      '}',
      'export class Child extends Owner { }',
      'export function use(port: Port): number {',
      '  const direct = new Owner()',
      '  new Child()',
      '  return port.kill() + direct.kill()',
      '}',
    ].join('\n'))
    const declarations = new Map(face.declarations.map(item => [item.id, item]))
    const uses = face.uses.filter(use => use.target !== undefined)
    expect(uses.map((use) => {
      const target = declarations.get(use.target ?? '')
      return [use.at.line, use.kind, target?.name, declarations.get(target?.owner ?? '')?.name]
    })).toEqual([
      [8, 'new', 'constructor', 'Owner'],
      [9, 'new', 'Child', undefined],
      [10, 'call', 'kill', 'Port'],
      [10, 'call', 'kill', 'Owner'],
    ])
  })

  it('preserves more than 32 physical calls and never interprets lookalike framework methods', () => {
    const calls = Array.from({ length: 34 }, () => '  other.dispatch(\'emit\', [\'example/action\'])').join('\n')
    const face = collect(`
export class Lookalike {
  dispatch(mode: string, args: string[]): string[] { return [mode, ...args] }
}
export function use(other: Lookalike): void {
${calls}
}
`)
    const dispatch = face.declarations.find(item => item.kind === 'member' && item.name === 'dispatch')
    expect(dispatch).toBeDefined()
    const uses = face.uses.filter(use => use.target === dispatch?.id)
    expect(uses).toHaveLength(34)
    expect(new Set(uses.map(use => use.at.line)).size).toBe(34)
    expect(uses.every(use => use.marks === undefined)).toBe(true)
  })

  it('does not assign a union call to the signature returned first by the checker', () => {
    const face = collect(`
export class First { listen(): string { return 'first' } }
export class Second { listen(): string { return 'second' } }
export function use(port: First | Second): string { return port.listen() }
`)
    const call = face.uses.find(use => use.kind === 'call')
    expect(call?.target).toBeUndefined()
    const declarations = new Map(face.declarations.map(item => [item.id, item]))
    const owners = call?.candidates?.map(id => declarations.get(declarations.get(id)?.owner ?? '')?.name)
    expect(owners?.sort()).toEqual(['First', 'Second'])
  })

  it.each([true, false])('uses only the public exports of a selected face entry (selected: %s)', (selected) => {
    const root = emptyWorkspace('source-anchors')
    const write = writer(root)
    const pkg = 'packages/fixture-uses'
    const slots = 'packages/fixture-slots'
    const aggregate = {
      compilerOptions: { module: 'ESNext', moduleResolution: 'Bundler', types: [], paths: {
        '@deepseek-ai/cordis': ['./vendor/fixture-cordis/src/index.ts'],
        '@deepseek-ai/dsh-client-ui-slots/client': [`./${slots}/src/index.ts`],
      } },
      files: [],
      references: [{ path: `./${pkg}` }, { path: `./${slots}` }, { path: './vendor/fixture-cordis' }],
    }
    const entryPackage = 'packages/typert/api-extractor'
    write(`${entryPackage}/package.json`, { name: '@fixture/api-export', exports: './src/api-export/host.ts' })
    for (const side of ['host', 'client'] as const) {
      const references = [...aggregate.references]
      if (selected) references.push({ path: `./${entryPackage}/tsconfig.${side}.json` })
      write(`tsconfig.${side}.json`, { ...aggregate, references })
      write(`${entryPackage}/tsconfig.${side}.json`, { files: [`src/api-export/${side}.ts`] })
    }
    for (const [dir, name] of [[pkg, '@fixture/uses'], [slots, '@fixture/slots'], ['vendor/fixture-cordis', '@fixture/cordis']] as const) {
      write(`${dir}/package.json`, { name, exports: './src/index.ts' })
      write(`${dir}/tsconfig.json`, { include: ['src'] })
    }
    write('vendor/fixture-cordis/src/index.ts', [
      'export interface Context { emit(name: string): void }',
      'export interface SelectedContext { emit(name: string): void }',
      'export interface Events { ready(): void }',
    ].join('\n'))
    write(`${slots}/src/index.ts`, 'export interface SlotMap { main: unknown }\nexport interface SlotFactoryMap {}\n')
    const cordisExports = "export type { SelectedContext as SERVICE, Events as EVENT } from '@deepseek-ai/cordis'"
    write(API_EXPORT_ENTRIES.host, cordisExports)
    write(API_EXPORT_ENTRIES.client, `${cordisExports}\nexport type { SlotMap as SLOT } from '@deepseek-ai/dsh-client-ui-slots/client'`)
    write(`${pkg}/src/index.ts`, [
      "import type { SERVICE as Actual } from '../../typert/api-extractor/src/api-export/host.ts'",
      'export interface Context { emit(name: string): void }',
      "export function use(real: Actual, decoy: Context) { real.emit('ready'); decoy.emit('fake') }",
    ].join('\n'))
    const results = new WorkspaceAnalyzer({ root, checkDiagnostics: false }).analyzeSources(apiProjection)
    const host = results.find(face => face.face === 'host')
    const client = results.find(face => face.face === 'client')
    expect(host?.uses.map(use => use.target)).toContain('@fixture/cordis:vendor/fixture-cordis/src/index.ts#SelectedContext.emit')
    expect(host?.domains?.slot).toBeUndefined()
    const marks = host?.uses.flatMap(use => use.marks ?? []).map(mark => [mark.domain, mark.role, mark.key])
    if (selected) {
      expect(host?.domains?.service).toBe('@fixture/cordis:vendor/fixture-cordis/src/index.ts#SelectedContext')
      expect(client?.domains?.slot).toContain('@fixture/slots:')
      expect(marks).toEqual([['event', 'emit', 'ready']])
    } else {
      expect(host?.domains).toEqual({})
      expect(client?.domains).toEqual({})
      expect(marks).toEqual([])
    }
  })
})

it('does not publish an implementation embedded in a computed API member name', () => {
  const collectKey = (text: string) => {
    const full = collect(`
      interface Context { api: Api }
      interface Payload { text: string }
      export class Api { [(() => { return '${text}' })()](input: Payload): Payload { return input } }
    `)
    const context = full.declarations.find(item => item.name === 'Context')
    if (!context) throw new Error('Missing API context')
    return apiGraph({ ...full, domains: { service: context.id } }, [])
  }
  const graph = collectKey('implementation-one')
  const member = graph.declarations.find(item => item.owner && item.kind === 'member' && item.member === 'method')
  expect(graph.declarations.some(item => item.name === 'Api')).toBe(true)
  expect(member?.signature).toBe('<computed>(input: Payload): Payload')
  expect(graph.declarations.map(item => item.signature).join('\n')).not.toContain('implementation-one')
  expect(collectKey('implementation-two').declarations.find(item => item.id === member?.id)?.signature).toBe(member?.signature)
  expect(member?.signatureLinks?.map(link => member.signature?.slice(link.start, link.end))).toEqual(['Payload', 'Payload'])
})
