import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { WorkspaceAnalyzer } from '@deepseek-ai/dsh-typert-generator'
import { emptyWorkspace, useMemoryWorkspaces } from '../../generator/tests/type-model-workspace.ts'
import { API_EXPORT_ENTRIES } from '../src/api-export/index.ts'
import { apiGraph } from '../src/api-graph.ts'
import { apiProjection } from '../src/source-facts.ts'

vi.mock('node:fs', async (original) => {
  const { memoryFileSystem } = await import('../../generator/tests/type-model-workspace.ts')
  return memoryFileSystem(await original<typeof import('node:fs')>())
})
useMemoryWorkspaces()

function analyze(face: 'host' | 'client', source: string, roles = '') {
  const root = emptyWorkspace('context-services')
  const write = (file: string, value: string | object): void => {
    const path = join(root, file)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value))
  }
  const packages = ['packages/fixture', 'packages/typert/api-extractor']
  write(`tsconfig.${face}.json`, { compilerOptions: { module: 'ESNext', moduleResolution: 'Bundler', types: [] },
    files: [], references: packages.map(path => ({ path: `./${path}` })) })
  for (const pkg of packages) {
    write(`${pkg}/package.json`, { name: `@fixture/${pkg.split('/').at(-1)}`, exports: './src/index.ts' })
    write(`${pkg}/tsconfig.json`, { include: ['src'] })
  }
  write(API_EXPORT_ENTRIES[face], `export type { Runtime as SERVICE, Bus as EVENT_SERVICE,
    Plugins as REGISTRY_SERVICE ${roles} } from '../../../../fixture/src/index'`)
  write('packages/fixture/src/index.ts', `
    export interface Bus { emit(key: string): void }
    export interface Plugins { inject(deps: string[]): void }
    ${source}`)
  const analyzer = new WorkspaceAnalyzer({ root, faces: [face], checkDiagnostics: false })
  const [facts] = analyzer.analyzeSources(apiProjection)
  if (!facts) throw new Error(`No ${face} face`)
  return facts
}

function scan(face: 'host' | 'client', source: string) {
  return analyze(face, source).uses.map(use => use.marks ?? [])
}

it.each([
  { method: 'register', service: 'slots', domain: 'slot' },
  { method: '$on', service: 'remote', domain: 'event' },
])('keeps a $service read beside its $method framework operation', ({ method, service, domain }) => {
  const facts = analyze('client', `
    export interface Slots { register(options: { name: string }, component: () => void): () => void }
    export interface RemoteClient { $on(key: string, listener: () => void): () => void }
    export interface Runtime {}
    declare module './index' { interface Runtime { slots: Slots; remote: RemoteClient } }
    function use(ctx: Runtime) { ctx.slots.register({ name: 'main' }, () => {}); ctx.remote.$on('ready', () => {}) }
  `, ', Slots as SLOT_CORE, RemoteClient as REMOTE_CLIENT')
  const call = facts.uses.find(use => facts.snapshot.declaration(use.target ?? '')?.name === method)
  expect(call?.marks).toContainEqual({ domain: 'service', role: 'read', key: service })
  expect(call?.marks?.some(mark => mark.domain === domain)).toBe(true)
})

it.each(['host', 'client'] as const)('does not mark the %s Context fiber as a service', (face) => {
  const facts = analyze(face, `
    interface Fiber { dispose(): void }
    interface Tasks { run(): void }
    export interface Runtime {}
    declare module './index' { interface Runtime { fiber: Fiber; typert: Tasks } }
    function entry(ctx: Runtime) { ctx.fiber.dispose(); ctx.typert.run() }
  `)
  const dispose = facts.uses.find(use => facts.snapshot.declaration(use.target ?? '')?.name === 'dispose')
  expect(dispose).toBeDefined()
  expect(dispose?.marks ?? []).toEqual([])
  expect(facts.uses.flatMap(use => use.marks ?? [])).toEqual([{ domain: 'service', role: 'read', key: 'typert' }])
})

it.each(['host', 'client'] as const)('does not mark direct or aliased %s invocation access as a service', (face) => {
  const facts = analyze(face, `
    interface Invocation { uplink(): void }
    interface Tasks { run(): void }
    export interface Runtime {}
    declare module './index' { interface Runtime { invocation: Invocation; typert: Tasks } }
    function entry(ctx: Runtime) { ctx.invocation.uplink() }
    class Handler {
      constructor(private ctx: Runtime) {}
      attach() { const invocation = this.ctx.invocation; invocation.uplink(); this.ctx.typert.run() }
    }
  `)
  const calls = facts.uses.filter(use => facts.snapshot.declaration(use.target ?? '')?.name === 'uplink')
  expect(calls).toHaveLength(2)
  expect(calls.map(use => use.marks ?? [])).toEqual([[], []])
  expect(facts.uses.flatMap(use => use.marks ?? [])).toEqual([{ domain: 'service', role: 'read', key: 'typert' }])
})

it.each([
  { form: 'call', source: 'function entry(ctx: Runtime) { ctx.inject({ jobs: false, cache: { strict: true }, logger: true }, () => {}) }' },
  { form: 'module', source: 'export const inject = { jobs: false, cache: { strict: true }, logger: true }; export function apply(ctx: Runtime) {}' },
  { form: 'class', source: 'export class Worker extends Provider { static inject = { jobs: false, cache: { strict: true }, logger: true } }' },
])('keeps object-form $form inject keys required regardless of their config values', ({ source }) => {
  const facts = analyze('host', `
    interface Logger { warn(message: string): void }
    export interface Runtime { logger?: Logger; inject(deps: object, callback: () => void): void; get(key: string): unknown }
    export class Provider { constructor(ctx: Runtime, key: string) {} }
    ${source}
    function optional(ctx: Runtime) { ctx.get('jobs'); ctx.logger?.warn('optional') }
  `, ', Provider as SERVICE_PROVIDER')
  const marks = facts.uses.flatMap(use => use.marks ?? [])
  expect(marks.filter(mark => mark.role === 'inject')).toEqual(
    ['jobs', 'cache', 'logger'].map(key => ({ domain: 'service', role: 'inject', key })),
  )
  expect(marks.filter(mark => mark.optional)).toEqual([
    { domain: 'service', role: 'get', key: 'jobs', optional: true },
    { domain: 'service', role: 'read', key: 'logger', optional: true },
  ])
})

it.each([
  { name: 'function variable', setup: 'let task = () => ctx.api.send(); task = () => {}', call: 'task()', target: 'task' },
  { name: 'class field', call: 'worker.task()', target: 'task',
    setup: 'class Worker { task = () => ctx.api.send(); constructor() { this.task = () => {} } }; const worker = new Worker()' },
  { name: 'parameter property', call: 'worker.task()', target: 'task',
    setup: 'class Worker { constructor(public task = () => ctx.api.send()) { this.task = () => {} } }; const worker = new Worker()' },
  { name: 'nested property', setup: 'const box = { item: { run() { ctx.api.send() } } }; box.item = { run() {} }', call: 'box.item.run()', target: 'run' },
  { name: 'receiver variable', setup: 'let receiver = { run() { ctx.api.send() } }; receiver = { run() {} }', call: 'receiver.run()', target: 'run' },
])('retains type-known calls after writes to a $name', ({ setup, call, target }) => {
  const facts = analyze('host', `
    export interface Runtime { api: { send(): void } }
    declare const ctx: Runtime
    ${setup}
    function entry() { ${call} }
    function caller() { entry() }
  `)
  const name = (id?: string) => facts.snapshot.declaration(id ?? '')?.name
  const use = facts.uses.find(item => name(item.container) === 'entry')
  expect(name(use?.target)).toBe(target)
  expect(use?.reason).toBeUndefined()
  const graph = apiGraph(facts, [])
  expect(graph.uses.filter(item => name(item.container) === 'entry')).toEqual([use])
  expect(graph.uses.some(item => name(item.container) === 'caller' && name(item.target) === 'entry')).toBe(true)
})

it('retains typed aliases through nested writes, delete expressions and assignment patterns', () => {
  const facts = analyze('client', `
    export interface Runtime { api: { run(): void } }
    function helper(ctx: Runtime) { ctx.api.run() }
    const box = { item: { helper }, removed: { helper }, loop: helper }
    box.item = { helper: () => {} }
    delete box.removed
    ;({ item: box.loop } = { item: () => {} })
    const forwarded = { nested: box.item.helper, removed: box.removed?.helper, loop: box.loop }
    function entry(ctx: Runtime) { forwarded.nested(ctx); forwarded.removed?.(ctx); forwarded.loop(ctx) }
    function caller(ctx: Runtime) { entry(ctx) }
  `)
  const name = (id?: string) => facts.snapshot.declaration(id ?? '')?.name
  const calls = facts.uses.filter(use => name(use.container) === 'entry')
  expect(calls.map(use => name(use.target))).toEqual(['nested', 'removed', 'loop'])
  expect(calls.every(use => use.reason === undefined)).toBe(true)
  const graph = apiGraph(facts, [])
  expect(graph.uses.filter(use => name(use.container) === 'entry')).toEqual(calls)
  expect(graph.declarations.map(item => item.name)).toContain('caller')
})

it.each([
  { name: 'factory result', setup: '', receiver: 'create()' },
  { name: 'nullish expression', setup: '', receiver: 'first ?? fallback' },
  { name: 'or expression', setup: '', receiver: 'first || fallback' },
  { name: 'typed annotation', setup: 'const selected: Api = flag ? one : two', receiver: 'selected' },
  { name: 'as assertion', setup: 'const selected = (flag ? one : two) as Api', receiver: 'selected' },
  { name: 'angle assertion', setup: 'const selected = <Api>(flag ? one : two)', receiver: 'selected' },
])('records checker API members from a type-known $name', ({ setup, receiver }) => {
  const facts = analyze('host', `
    export interface Runtime { api: Api }
    interface Api { send(): void }
    declare const first: Api | undefined, fallback: Api, flag: boolean
    declare function create(): Api
    const one = { send() {} }, two = { send() {}, extra: true }
    ${setup}
    function entry() { (${receiver}).send() }
  `)
  const api = facts.declarations.find(item => item.name === 'Api')
  if (!api) throw new Error('Missing API type')
  const method = facts.snapshot.membersOf(api.id).find(item => item.name === 'send')
  if (!method) throw new Error('Missing API member')
  const name = (id?: string) => facts.snapshot.declaration(id ?? '')?.name
  const call = apiGraph(facts, []).uses.find(use => name(use.container) === 'entry' && name(use.target) === 'send')
  expect(call?.target).toBe(method.id)
  expect(call?.candidates).toBeUndefined()
})

it('records type-known calls in unreachable and alternative branches', () => {
  const facts = analyze('host', `
    export interface Runtime { api: { run(): void } }
    function entry(ctx: Runtime, flag: boolean) {
      if (false) ctx.api.run()
      if (flag) ctx.api.run(); else ctx.api.run()
    }
    function caller(ctx: Runtime) { entry(ctx, false) }
  `)
  const graph = apiGraph(facts, [])
  const name = (id?: string) => facts.snapshot.declaration(id ?? '')?.name
  expect(graph.uses.map(use => [name(use.container), name(use.target)])).toEqual([
    ['entry', 'run'], ['entry', 'run'], ['entry', 'run'], ['caller', 'entry'],
  ])
})

it('takes candidates from the compiler union across direct, nested and returned receivers', () => {
  const facts = analyze('host', `
    export interface Runtime { api: { run(): void } }
    declare const flag: boolean
    class One { readonly kind = 'one'; run(ctx: Runtime) { ctx.api.run() } }
    class Two { readonly kind = 'two'; run(ctx: Runtime) {} }
    const one = new One(), two = new Two()
    two.run = () => {}
    const chosen = flag ? one : two, box = { chosen }
    function select() { return chosen }
    function entry(ctx: Runtime) { chosen.run(ctx); box.chosen.run(ctx); select().run(ctx) }
    function caller(ctx: Runtime) { entry(ctx) }
  `)
  const name = (id?: string) => facts.snapshot.declaration(id ?? '')?.name
  const methods = facts.declarations.filter(item => item.name === 'run' && item.member === 'method'
    && ['One', 'Two'].includes(name(item.owner) ?? ''))
  const targets = methods.map(item => item.id).sort()
  expect(methods.map(item => name(item.owner))).toEqual(['One', 'Two'])
  const calls = facts.uses.filter(use => name(use.container) === 'entry' && use.candidates)
  expect(calls).toHaveLength(3)
  for (const call of calls) expect(call).toMatchObject({ reason: 'multiple', candidates: targets })
  const graph = apiGraph(facts, [])
  expect(graph.uses.filter(use => use.candidates)).toEqual(calls)
  expect(graph.declarations.map(item => item.name)).toContain('caller')
})

it('marks the called member, not parameters or other properties that reuse its signature', () => {
  const facts = analyze('host', `
    export interface Runtime { emit(key: string): void; on(key: string): void }
    function work(cb: Runtime['emit']) { cb('callback') }
    function caller() { work(() => {}) }
    function wrapper(other: { emit: Runtime['emit'] }) { other.emit('property') }
    function direct(ctx: Runtime) {
      ctx.emit('direct')
      const { emit: publish } = ctx
      publish('destructured')
      const listen: Runtime['emit'] = ctx.on
      listen('alias')
    }`)
  expect(facts.uses.flatMap(use => use.marks ?? []).map(mark => [mark.role, mark.key])).toEqual([
    ['emit', 'direct'], ['emit', 'destructured'], ['listen', 'alias'],
  ])
  const graph = apiGraph(facts, [])
  expect(graph.declarations.map(item => item.name)).toEqual(expect.arrayContaining(['work', 'caller', 'wrapper']))
  const callback = graph.uses.find(use => facts.snapshot.declaration(use.container ?? '')?.name === 'work')
  expect(callback?.target).toBeUndefined()
  expect(facts.snapshot.declaration(callback?.signatureTarget ?? '')?.name).toBe('emit')
  expect(callback?.marks).toBeUndefined()
})

it('keeps calls forwarded from inline object functions and methods without treating the owner as its own alias', () => {
  const facts = analyze('host', `
    export interface Runtime { api: { run(): void } }
    declare const ctx: Runtime
    const one = {
      arrow: (() => ctx.api.run()) satisfies () => void,
      ordinary: function () { ctx.api.run() },
      method() { ctx.api.run() },
    }
    const two = { copy: one.arrow, invoke: one.ordinary, start: one.method }
    const three = { forward: two.copy }
    function entry() { three.forward(); two.invoke(); two.start() }
    function caller() { entry() }
    function unrelated(cb: typeof one.method) { const holder = { cb }; holder.cb() }`)
  const graph = apiGraph(facts, [])
  const name = (id?: string) => facts.snapshot.declaration(id ?? '')?.name
  expect(graph.uses.map(use => [name(use.container), name(use.target)])).toEqual([
    ['arrow', 'run'], ['ordinary', 'run'], ['method', 'run'],
    ['entry', 'forward'], ['entry', 'invoke'], ['entry', 'start'], ['caller', 'entry'],
    ['unrelated', 'cb'],
  ])
  const owners = graph.uses.slice(0, 3).map(use => use.container ?? '')
  expect(owners.map(id => facts.snapshot.aliasesOf(id).map(name))).toEqual([['copy', 'forward'], ['invoke'], ['start']])
  for (const id of owners) expect(facts.snapshot.callersOf(id)).toEqual([])
})

it('preserves typed class receiver methods whose fields are assigned by the constructor', () => {
  const facts = analyze('host', `
    export interface Runtime { api: Api }
    class Api { run() {} }
    class Consumer {
      readonly ctx: Runtime
      constructor(ctx: Runtime) { this.ctx = ctx }
      use() { this.ctx.api.run() }
    }
    function start(value: Consumer) { value.use() }`)
  const graph = apiGraph(facts, [])
  const name = (id?: string) => facts.snapshot.declaration(id ?? '')?.name
  expect(graph.uses.map(use => [name(use.container), name(use.target)])).toEqual([
    ['use', 'run'], ['start', 'use'],
  ])
})

it('retains declared methods when a typed receiver or service binding changes', () => {
  const facts = analyze('host', `
    export interface Runtime { api: { run(): void } }
    class Worker { execute(ctx: Runtime) { ctx.api.run() } }
    class Owner {
      binding: { service?: Worker } = {}
      replace(service: Worker) { this.binding = { service } }
      read(ctx: Runtime) { const binding = this.binding; binding.service?.execute(ctx) }
    }
    function invoke(ctx: Runtime, flag: boolean) {
      let worker = flag ? new Worker() : undefined
      worker = new Worker()
      worker.execute(ctx)
    }`)
  const graph = apiGraph(facts, [])
  const name = (id?: string) => facts.snapshot.declaration(id ?? '')?.name
  expect(graph.uses.map(use => [name(use.container), name(use.target)])).toEqual([
    ['execute', 'run'], ['read', 'execute'], ['invoke', 'execute'],
  ])
})

it('preserves unique-symbol conditional candidates and aliases without confusing literal underscore names', () => {
  const facts = analyze('host', `
    export interface Runtime { api: { run(): void } }
    declare const flag: boolean, sym: unique symbol
    function helper(ctx: Runtime) { ctx.api.run() }
    function noop(ctx: Runtime) {}
    const one = { kind: 'one' as const, [sym]: helper, '__@literal': helper, __value: helper }
    const two = { kind: 'two' as const, [sym]: noop, '__@literal': noop, __value: noop }
    const chosen = flag ? one : two
    const forwarded = { symbolic: one[sym], literal: one['__@literal'], plain: one.__value }
    function entry(ctx: Runtime) { chosen[sym](ctx); chosen['__@literal'](ctx); chosen.__value(ctx) }
    function valid(ctx: Runtime) { forwarded.symbolic(ctx); forwarded.literal(ctx); forwarded.plain(ctx) }
  `)
  const name = (id?: string) => facts.snapshot.declaration(id ?? '')?.name
  const calls = facts.uses.filter(use => name(use.container) === 'entry')
  expect(calls).toHaveLength(3)
  for (const [index, call] of calls.entries()) {
    expect(call.target).toBeUndefined()
    expect(call.reason).toBe('multiple')
    expect(call.candidates?.map(name)).toEqual(Array(2).fill(['__@sym', '__@literal', '__value'][index]))
  }
  const graph = apiGraph(facts, [])
  expect(graph.uses.map(use => name(use.container))).toEqual(['helper', 'entry', 'entry', 'entry', 'valid', 'valid', 'valid'])
  const helper = graph.declarations.find(item => item.kind === 'function' && item.name === 'helper')
  if (!helper) throw new Error('Missing helper')
  expect(facts.snapshot.aliasesOf(helper.id).map(name)).toEqual(['__@sym', '__@literal', '__value', 'symbolic', 'literal', 'plain'])
  expect(facts.snapshot.callersOf(helper.id)).toEqual([])
})

it('keeps one target when conditional receivers expose the same declared class method', () => {
  const facts = analyze('host', `
    export interface Runtime { api: { run(): void } }
    declare const flag: boolean
    class Helper { run(ctx: Runtime) { ctx.api.run() } }
    const one = new Helper(), two = new Helper()
    const chosen = flag ? one : two
    function entry(ctx: Runtime) { chosen.run(ctx) }`)
  const helper = facts.declarations.find(item => item.name === 'Helper')
  if (!helper) throw new Error('Missing class fixture')
  const method = facts.snapshot.membersOf(helper.id).find(item => item.name === 'run')
  const call = facts.uses.find(use => facts.snapshot.declaration(use.container ?? '')?.name === 'entry')
  expect(call?.target).toBe(method?.id)
  expect(call?.candidates).toBeUndefined()
  expect(apiGraph(facts, []).uses.map(use => facts.snapshot.declaration(use.container ?? '')?.name)).toEqual(['run', 'entry'])
})

it('does not count a nullish receiver as an alternative method at a guarded call', () => {
  const facts = analyze('host', `
    export interface Runtime { api: { run(): void } }
    declare const flag: boolean
    class Helper { run(ctx: Runtime) { ctx.api.run() } }
    const chosen = flag ? new Helper() : undefined
    function entry(ctx: Runtime) { chosen?.run(ctx); if (chosen) chosen.run(ctx) }`)
  const helper = facts.declarations.find(item => item.name === 'Helper')
  if (!helper) throw new Error('Missing class fixture')
  const method = facts.snapshot.membersOf(helper.id).find(item => item.name === 'run')
  const calls = facts.uses.filter(use => facts.snapshot.declaration(use.container ?? '')?.name === 'entry')
  expect(calls).toHaveLength(2)
  for (const call of calls) {
    expect(call.target).toBe(method?.id)
    expect(call.candidates).toBeUndefined()
  }
})

it('keeps function values forwarded from class methods and arrow fields as distinct callable members', () => {
  const facts = analyze('host', `
    export interface Runtime { api: { run(): void } }
    class Helper {
      run(ctx: Runtime) { ctx.api.run() }
      task = (ctx: Runtime) => ctx.api.run()
    }
    const service = new Helper()
    const forwarded = { method: service.run, field: service.task }
    function entry(ctx: Runtime) { forwarded.method(ctx); forwarded.field(ctx) }`)
  const graph = apiGraph(facts, [])
  const name = (id?: string) => facts.snapshot.declaration(id ?? '')?.name
  expect(graph.uses.map(use => [name(use.container), name(use.target)])).toEqual([
    ['run', 'run'], ['task', 'run'], ['entry', 'method'], ['entry', 'field'],
  ])
})

it('requires a bound enumeration operation for both dispatch and the callbacks it yields', () => {
  const facts = analyze('host', `
    export interface Runtime {}
    export interface Bus { dispatch(mode: string, args: string[]): (() => void)[] }
    function work(dispatch: Bus['dispatch'], bus: Bus) {
      for (const cb of dispatch('emit', ['borrowed'])) cb()
      const enumerate = bus.dispatch
      for (const cb of enumerate('emit', ['actual'])) cb()
    }`)
  expect(facts.uses.flatMap(use => use.marks ?? []).map(mark => [mark.role, mark.key])).toEqual([
    ['enumerate', 'actual'], ['manualDispatch', 'actual'],
  ])
})

it('retains definite service reads and callers when a callee has no unique signature', () => {
  const facts = analyze('client', `
    interface Log { dynamic: any; union: (() => void) | ((message?: string) => number) }
    export interface Runtime { logger: Log }
    function work(ctx: Runtime) { ctx.logger.dynamic(); ctx.logger?.union() }
    function caller(ctx: Runtime) { work(ctx) }
    function unrelated(other: { logger: Log }) { other.logger.dynamic() }`)
  const read = { domain: 'service', role: 'read', key: 'logger' }
  expect(facts.uses.map(use => use.marks ?? [])).toEqual([[read], [{ ...read, optional: true }], [], []])
  const graph = apiGraph(facts, [])
  expect(graph.uses.map(use => use.container && facts.snapshot.declaration(use.container)?.name)).toEqual(['work', 'work', 'caller', 'unrelated'])
  expect(facts.snapshot.declaration(graph.uses[0]?.target ?? '')?.name).toBe('dynamic')
  expect(graph.uses[3]?.target).toBe(graph.uses[0]?.target)
  expect(graph.uses[0]?.signatureTarget).toBeUndefined()
})

it('retains the service read when only the method key is open or ambiguous', () => {
  const facts = analyze('host', `
    interface Log { warn(): void; error(): void; [name: string]: () => void }
    export interface Runtime { logger: Log; baseUrl: Log }
    function report(ctx: Runtime, level: 'warn' | 'error') { ctx.logger[level]() }
    function dynamic(ctx: Runtime, name: string) { ctx.logger?.[name]() }
    function caller(ctx: Runtime) { dynamic(ctx, 'info') }
    function uncertain(ctx: Runtime, service: 'logger' | 'baseUrl') { ctx[service].warn() }
    function unrelated(other: { logger: Log }, name: string) { other.logger[name]() }`)
  const read = { domain: 'service', role: 'read', key: 'logger' }
  expect(facts.uses.map(use => use.marks ?? [])).toEqual([[read], [{ ...read, optional: true }], [], [], []])
  const graph = apiGraph(facts, [])
  const [report, dynamic] = graph.uses
  expect(report?.target).toBeUndefined()
  expect(report?.candidates?.map(id => facts.snapshot.declaration(id)?.name).sort()).toEqual(['error', 'warn'])
  expect(dynamic).toMatchObject({ reason: 'unresolved', marks: [{ ...read, optional: true }] })
  expect(dynamic?.target).toBeUndefined()
  expect(graph.uses.map(use => facts.snapshot.declaration(use.container ?? '')?.name)).toContain('caller')
})

it('preserves the service read across a type assertion without substituting its original method', () => {
  const facts = analyze('host', `
    interface Log { warn(): void }
    export interface Runtime { logger: Log }
    function use(ctx: Runtime) {
      (ctx.logger as Log).warn();
      (ctx.logger as { warn(): void }).warn()
      const { warn } = ctx.logger as Log
      warn()
    }`)
  const read = { domain: 'service', role: 'read', key: 'logger' }
  expect(facts.uses.map(use => use.marks)).toEqual([[read], [read], [read]])
  const [direct, other, alias] = facts.uses.map(use => use.target)
  expect(direct).toBeDefined()
  expect(alias).toBe(direct)
  expect(other).toBeDefined()
  expect(other).not.toBe(direct)
})

it('distinguishes direct service reads from other calls on the same declared member', () => {
  const facts = analyze('client', `
    interface Log { warn(): void; error(): void; dynamic: any }
    export interface Runtime { logger: Log }
    function use(ctx: Runtime, level: 'warn' | 'error') {
      const { logger } = ctx
      logger.warn()
      const { logger: alias } = ctx
      alias[level]()
      const { logger: { warn } } = ctx
      warn()
    }
    function work(ctx: Runtime) { const { logger } = ctx; logger.dynamic() }
    function caller(ctx: Runtime) { work(ctx) }
    function uncertain(ctx: Runtime, other: { logger: Log }) {
      let { logger } = ctx
      logger = other.logger
      logger.dynamic()
      const { logger: fallback = other.logger } = ctx
      fallback.dynamic()
      const { logger: unrelated } = other
      unrelated.dynamic()
    }`)
  const read = { domain: 'service', role: 'read', key: 'logger' }
  expect(facts.uses.map(use => use.marks ?? [])).toEqual([[read], [read], [read], [read], [], [], [], []])
  const graph = apiGraph(facts, [])
  expect(graph.uses.map(use => facts.snapshot.declaration(use.container ?? '')?.name)).toEqual([
    'use', 'use', 'use', 'work', 'caller', 'uncertain', 'uncertain', 'uncertain',
  ])
  expect(graph.uses.slice(-3).map(use => use.target)).toEqual(Array(3).fill(graph.uses[3]?.target))
})

it('keeps callers across wrapped function variables without attributing calls to the type assertion', () => {
  const facts = analyze('host', `
    export interface Runtime { logger: { warn(): void } }
    const helper = ((ctx: Runtime) => ctx.logger.warn()) satisfies (ctx: Runtime) => void
    const run = (function (ctx: Runtime) { helper(ctx) }) as (ctx: Runtime) => void
    function entry(ctx: Runtime) { run(ctx) }`)
  const graph = apiGraph(facts, [])
  const name = (id?: string) => facts.snapshot.declaration(id ?? '')?.name
  expect(graph.uses.map(use => [name(use.container), name(use.target)])).toEqual([
    ['helper', 'warn'], ['run', 'helper'], ['entry', 'run'],
  ])
  expect(graph.uses[0]?.marks).toEqual([{ domain: 'service', role: 'read', key: 'logger' }])
})

it.each(['host', 'client'] as const)('links built-in %s service reads and reflection operations only by declaration', (face) => {
  const marks = scan(face, `
    interface Reflections { provide(key: string, value: object): void; get(key: string): unknown }
    interface Log { (scope: string): void; warn(message: string): void }
    declare const internal: unique symbol
    declare const symbols: { readonly services: unique symbol; readonly components: unique symbol }
    export interface Runtime { logger: Log; [symbols.services]: Reflections; baseUrl: Log; [internal]: Log; events: Bus; [symbols.components]: Plugins }
    interface Unrelated { logger: Log; [symbols.services]: { provide(key: string, value: object): void } }
    export function use(ctx: Runtime, other: Unrelated) {
      ctx[symbols.services].provide('widget', {})
      ctx[symbols.services].get('cache')
      ctx.logger.warn('warn')
      ctx.logger('child')
      ctx.events.emit('ready')
      ctx[symbols.components].inject(['task'])
      ctx.baseUrl.warn('not a service')
      ctx[internal].warn('not a service')
      other.logger.warn('not a service')
      other[symbols.services].provide('unrelated', {})
    }`)
  expect(marks.map(site => site.map(mark => [mark.role, mark.key]))).toEqual([
    [['provide', 'widget'], ['read', 'services']], [['get', 'cache'], ['read', 'services']],
    [['read', 'logger']], [['read', 'logger']], [['emit', 'ready'], ['read', 'events']], [['inject', 'task'], ['read', 'components']],
    [], [], [], [],
  ])
})

it('tracks callable services and nested members through definite receiver accesses', () => {
  const marks = scan('client', `
    interface Log { (scope: string): void; warn(message: string): void; child(): Log }
    interface Tables { local: { get(key: string): void } }
    export interface Runtime { logger: Log; baseUrl: Log }
    declare module './index' { interface Runtime { typert: Tables } }
    interface Other { logger: Log; typert: Tables }
    export function use(ctx: Runtime, other: Other, mixed: Runtime | Other, key: 'logger' | 'baseUrl') {
      ctx.logger.warn('direct')
      ctx['logger'].warn('indexed')
      const log = ctx.logger
      log.warn('alias')
      log('child')
      ctx.typert.local.get('item')
      const local = ctx['typert'].local
      local.get('alias')
      ctx.typert?.local['get']('optional')
      ctx.logger.child().warn('returned')
      let mutable = ctx.logger
      mutable = other.logger
      mutable.warn('mutable')
      const retyped: { warn(value: string): void } = ctx.logger
      retyped.warn('changed declaration')
      mixed.logger.warn('mixed declarations')
      ctx[key].warn('ambiguous')
      other['logger'].warn('same type')
      other.typert.local.get('same chain')
    }`)
  const log = { domain: 'service', role: 'read', key: 'logger' }
  const tables = { domain: 'service', role: 'read', key: 'typert' }
  expect(marks).toEqual([
    [log], [log], [log], [log], [tables], [tables], [{ ...tables, optional: true }],
    [], [log], [], [], [], [], [], [],
  ])
})
