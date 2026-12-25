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

function scan(source: string) {
  const root = emptyWorkspace('parameter-keys')
  const pkg = join(root, 'packages/keys')
  mkdirSync(join(pkg, 'src'), { recursive: true })
  writeFileSync(join(root, 'tsconfig.host.json'), JSON.stringify({ files: [], references: [{ path: './packages/keys' }] }))
  writeFileSync(join(pkg, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true, types: [] }, include: ['src'] }))
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: '@fixture/keys', exports: './src/index.ts' }))
  writeFileSync(join(pkg, 'src/index.ts'), source)
  const [face] = new WorkspaceAnalyzer({ root, faces: ['host'], checkDiagnostics: false }).analyzeSources(apiProjection)
  if (!face) throw new Error('Missing Host fixture')
  return face
}

it('records field, constructor-default, callback and static-block references in lexical containers', () => {
  const full = scan(`
    interface Context { api: { run(): number } }
    declare const ctx: Context
    declare function consume(callback: () => number): void
    export class Worker {
      static shared = ctx.api.run()
      value = ctx.api.run()
      job = () => ctx.api.run()
      subscription = consume(() => ctx.api.run())
      constructor(public task = () => ctx.api.run(), ordinary = () => ctx.api.run()) {}
      method() { consume(() => ctx.api.run()) }
      static { ctx.api.run() }
    }
    function callback() { consume(() => ctx.api.run()) }
  `)
  const service = full.declarations.find(item => item.name === 'Context')?.id
  if (!service) throw new Error('Missing context')
  const graph = apiGraph({ ...full, domains: { service } }, [])
  const name = (id?: string) => full.snapshot.declaration(id ?? '')?.name
  expect(graph.uses.filter(use => name(use.target) === 'run').map(use => name(use.container))).toEqual([
    'shared', 'value', 'job', 'subscription', 'task', 'constructor', 'method', 'Worker', 'callback',
  ])
})

it.each([
  '[ctx.api.key()]: () => ctx.api.send()',
  '[ctx.api.key()]() { ctx.api.send() }',
])('keeps computed names and callable bodies on their source member: %s', (member) => {
  const full = scan(`
    interface Context { api: { key(): string; send(): void } }
    declare const ctx: Context
    function make() { return { ${member} } }
  `)
  const service = full.declarations.find(item => item.name === 'Context')?.id
  if (!service) throw new Error('Missing context')
  const graph = apiGraph({ ...full, domains: { service } }, [])
  const name = (id?: string) => full.snapshot.declaration(id ?? '')?.name
  expect(graph.uses.map(use => [name(use.container), name(use.target)])).toEqual([
    ['__computed', 'key'], ['__computed', 'send'],
  ])
})

it('keeps public parameter properties and their types independently of a private constructor', () => {
  const full = scan(`
    interface Context { step: ToolStep }
    interface Agent { label: string }
    class ToolStep {
      private constructor(readonly agent: Agent, public run: () => void, protected key: string, private secret: string, plain: number) {}
    }
    function start(step: ToolStep) { step.run() }
  `)
  const item = (name: string) => full.declarations.find(d => d.name === name)
  const context = item('Context'), step = item('ToolStep')
  if (!context || !step) throw new Error('Missing service fixture')
  expect(item('key')).toMatchObject({ owner: step.id, member: 'property', visibility: 'protected' })
  expect(item('secret')).toMatchObject({ owner: step.id, member: 'property', visibility: 'private' })
  expect(item('plain')).toBeUndefined()
  const graph = apiGraph({ ...full, domains: { service: context.id } }, [])
  expect(graph.declarations.filter(d => d.owner === step.id)).toMatchObject([
    { name: 'agent', kind: 'member', member: 'property', signature: 'readonly agent: Agent', typeRefs: [item('Agent')?.id] },
    { name: 'run', kind: 'member', member: 'property', signature: 'run: () => void' },
  ])
  expect(graph.declarations.map(d => d.name)).toContain('Agent')
  expect(graph.uses).toMatchObject([{ container: item('start')?.id, target: item('run')?.id }])
})

it.each(['', 'public ', 'readonly '])('uses the source declaration of a %sparameter default', (modifier) => {
  const full = scan(`
    interface Context { api: { run(): number } }
    declare const ctx: Context
    export class Worker { constructor(${modifier}value = ctx.api.run()) {} }
    function entry() { new Worker() }
    function start() { entry() }
  `)
  const context = full.declarations.find(item => item.name === 'Context')
  const worker = full.declarations.find(item => item.name === 'Worker')
  if (!context || !worker) throw new Error('Missing constructor fixture')
  const value = full.snapshot.membersOf(worker.id).find(member => member.name === 'value')
  if (modifier) expect(value).toMatchObject({ kind: 'member', member: 'property', owner: worker.id })
  else expect(value).toBeUndefined()
  const graph = apiGraph({ ...full, domains: { service: context.id } }, [])
  const names = new Map(graph.declarations.map(item => [item.id, item.name]))
  if (modifier) {
    expect(graph.uses.map(use => [names.get(use.container ?? ''), use.kind, names.get(use.target ?? '')])).toEqual([
      ['value', 'call', 'run'],
    ])
  } else {
    expect(graph.uses.map(use => [names.get(use.container ?? ''), use.kind, names.get(use.target ?? '')])).toEqual([
      ['constructor', 'call', 'run'], ['entry', 'new', 'constructor'], ['start', 'call', 'entry'],
    ])
  }
  const construction = full.uses.find(use => full.snapshot.declaration(use.container ?? '')?.name === 'entry')
  expect(construction?.kind).toBe('new')
  expect(full.snapshot.declaration(construction?.target ?? '')?.kind).toBe('constructor')
})

it('preserves local function declarations created inside initializing IIFEs', () => {
  const full = scan(`
    interface Context { api: { run(): number } }
    declare const ctx: Context
    export class Worker {
      task = (() => { const send = () => ctx.api.run(); return { send } })()
    }
    function use(worker: Worker) { worker.task.send() }
    function entry(worker: Worker) { use(worker) }
    function defaulted(helper = (() => { const send = () => ctx.api.run(); return { send } })()) { helper.send() }
    function start() { defaulted() }
  `)
  const service = full.declarations.find(item => item.name === 'Context')?.id
  if (!service) throw new Error('Missing context')
  const graph = apiGraph({ ...full, domains: { service } }, [])
  const name = (id?: string) => full.snapshot.declaration(id ?? '')?.name
  expect(graph.uses.map(use => [name(use.container), name(use.target)])).toEqual([
    ['send', 'run'], ['use', 'send'], ['entry', 'use'], ['send', 'run'], ['defaulted', 'send'], ['start', 'defaulted'],
  ])
  for (const use of graph.uses.filter(use => name(use.target) === 'send')) {
    expect(full.snapshot.declaration(use.target ?? '')?.kind).toBe('member')
  }
})

it.each([
  'return () => ctx.api.send()',
  'return function () { ctx.api.send() }',
  'consume(() => ctx.api.send())',
  'consume(function () { ctx.api.send() })',
])(
  'records an anonymous function body in its enclosing source container: %s', (body) => {
    const full = scan(`
      interface Context { api: { send(): void } }
      declare const ctx: Context
      declare function consume(callback: () => void): void
      export function make() { ${body} }
      function entry() { make() }
    `)
    const service = full.declarations.find(item => item.name === 'Context')?.id
    if (!service) throw new Error('Missing context')
    const graph = apiGraph({ ...full, domains: { service } }, [])
    const name = (id?: string) => full.snapshot.declaration(id ?? '')?.name
    expect(graph.uses.map(use => [name(use.container), name(use.target)])).toEqual([
      ['make', 'send'], ['entry', 'make'],
    ])
  },
)

it('keeps named local functions and direct IIFEs in an ordinary function body', () => {
  const full = scan(`
    interface Context { api: { send(): void } }
    declare const ctx: Context
    function run() {
      const task = () => ctx.api.send()
      task()
      ;(() => ctx.api.send())()
      ;(function () { ctx.api.send() })()
    }
    function entry() { run() }
  `)
  const service = full.declarations.find(item => item.name === 'Context')?.id
  if (!service) throw new Error('Missing context')
  const graph = apiGraph({ ...full, domains: { service } }, [])
  const name = (id?: string) => full.snapshot.declaration(id ?? '')?.name
  expect(graph.uses.map(use => [name(use.container), name(use.target)])).toEqual([
    ['task', 'send'], ['run', 'task'], ['run', 'send'], ['run', 'send'], ['entry', 'run'],
  ])
})

it('keeps private method lookup stable across conditional instances of the same class', () => {
  const full = scan(`
    interface Context { api: { send(): void } }
    declare const flag: boolean
    export class Worker {
      #send(ctx: Context) { ctx.api.send() }
      run(ctx: Context) { const selected = flag ? this : new Worker(); selected.#send(ctx) }
    }
    function entry(ctx: Context) { new Worker().run(ctx) }
  `)
  const service = full.declarations.find(item => item.name === 'Context')?.id
  if (!service) throw new Error('Missing context')
  const graph = apiGraph({ ...full, domains: { service } }, [])
  const method = full.declarations.find(item => item.member === 'method' && item.visibility === '#private')
  if (!method) throw new Error('Missing private method')
  const call = graph.uses.find(use => full.snapshot.declaration(use.container ?? '')?.name === 'run')
  expect(call?.target).toBe(method.id)
  expect(call?.candidates).toBeUndefined()
  expect(graph.declarations.map(item => item.name)).toContain('entry')
})

it('uses lexical declarations for heritage, computed names and decorator expressions', () => {
  const full = scan(`
    declare const key: unique symbol
    export class Base {}
    interface Context { api: { base(): typeof Base; key(): typeof key;
      decorate(): (value: unknown, context: unknown) => void; classDecorate(): (value: unknown, context: unknown) => void } }
    declare const ctx: Context
    function define() {
      @ctx.api.classDecorate() class Worker extends ctx.api.base() {
        [ctx.api.key()](): void {}
        @ctx.api.decorate() method(): void {}
      }
      return Worker
    }
    function entry() { define() }
  `)
  const service = full.declarations.find(item => item.name === 'Context')?.id
  if (!service) throw new Error('Missing context')
  const graph = apiGraph({ ...full, domains: { service } }, [])
  const name = (id?: string) => full.snapshot.declaration(id ?? '')?.name
  expect(graph.uses.map(use => [name(use.container), name(use.target)])).toEqual([
    ['Worker', 'classDecorate'], ['Worker', 'base'], ['__@key', 'key'], ['method', 'decorate'],
  ])
})

it('records function bodies in ordinary parameter defaults on their lexical function or method', () => {
  const full = scan(`
    interface Context { api: { run(): number } }
    declare const ctx: Context
    function deferred(task = () => ctx.api.run()) {}
    function immediate(task = ctx.api.run()) {}
    export class Worker { method(task = function () { return ctx.api.run() }) {} }
    function a() { deferred() }
    function b() { immediate() }
    function c(worker: Worker) { worker.method() }
  `)
  const service = full.declarations.find(item => item.name === 'Context')?.id
  if (!service) throw new Error('Missing context')
  const graph = apiGraph({ ...full, domains: { service } }, [])
  const name = (id?: string) => full.snapshot.declaration(id ?? '')?.name
  expect(graph.uses.map(use => [name(use.container), name(use.target)])).toEqual([
    ['deferred', 'run'], ['immediate', 'run'], ['method', 'run'], ['a', 'deferred'], ['b', 'immediate'], ['c', 'method'],
  ])
})

it('retains calls to function-valued object members and keeps sibling implementation details out of the graph', () => {
  const full = scan(`
    interface Context { api: Api }
    interface Payload { text: string }
    class Api {
      nested = { run: (input: Payload): Payload => input, ping: function (): void {},
        child: { run: (): void => {} }, label: 'hidden' }
    }
    function work(ctx: Context, p: Payload) { ctx.api.nested.run(p); ctx.api.nested.child.run(); ctx.api.nested.ping() }
    function start(ctx: Context, p: Payload) { work(ctx, p) }
    function unrelated() { const data = { run: () => {} }; data.run() }
  `)
  const service = full.declarations.find(item => item.name === 'Context')?.id
  if (!service) throw new Error('Missing context')
  const graph = apiGraph({ ...full, domains: { service } }, [])
  const items = new Map(graph.declarations.map(d => [d.id, d]))
  const targets = graph.uses.map(u => items.get(u.target ?? ''))
  expect(targets.map(d => d?.name)).toEqual(['run', 'run', 'ping', 'work'])
  expect(targets.slice(0, 3).map(d => items.get(d?.parent ?? '')?.name)).toEqual(['nested', 'child', 'nested'])
  expect(targets[0]).toMatchObject({ member: 'property', callable: true, signature: 'run(input: Payload): Payload' })
  expect(targets[0]?.signatureLinks).toHaveLength(2)
  expect(graph.declarations.some(d => d.name === 'unrelated' || d.name === 'label')).toBe(false)
})

it('keeps static, unique-symbol and literal member targets and containers stable across reordering', () => {
  const literal = `symbol:${encodeURIComponent('@fixture/keys:packages/keys/src/index.ts#key')}`
  const members = ['static call()', "'static:call'()", "'static%3Acall'()", '[key]()', `'${literal}'()`, "'run/start'()"]
  function identities(order: string[]) {
    const full = scan(`
      declare const key: unique symbol
      function record() {}
      class Pair { ${order.map(name => `${name} { record() }`).join('\n')} }
      function use(p: Pair) { Pair.call(); p['static:call'](); p['static%3Acall'](); p[key](); p['${literal}'](); p['run/start']() }
    `)
    const byName = new Map(full.declarations.map(d => [d.name, d.id]))
    const targets = full.uses.filter(u => u.container === byName.get('use')).map(u => u.target)
    const containers = full.uses.filter(u => u.target === byName.get('record')).map(u => u.container)
    expect(targets).toEqual(['call', 'static:call', 'static%3Acall', '__@key', literal, 'run/start'].map(name => byName.get(name)))
    expect(new Set(targets).size).toBe(members.length)
    expect(targets[5]).toBe(`${byName.get('Pair')}.run/start`)
    expect(containers).toEqual(order.map(name => targets[members.indexOf(name)]))
    return targets
  }
  expect(identities([...members].reverse())).toEqual(identities(members))
})

it('preserves required parameter positions and type links in exported service signatures', () => {
  const full = scan(`
    interface Context { api: Service }
    interface Payload { text: string }
    class Service {
      run(a: number = 1, b: string): void {}
      send(read: () => Payload = () => ({ text: '' }), data: Payload, retries: number = 3): void {}
      accept(data: Payload | undefined = undefined, name: string): void {}
      infer(level = 0, name: string): void {}
    }
  `)
  const service = full.declarations.find(item => item.name === 'Context')
  if (!service) throw new Error('Missing service fixture')
  const graph = apiGraph({ ...full, domains: { service: service.id } }, [])
  const item = (name: string) => graph.declarations.find(d => d.name === name)
  expect(item('run')?.signature).toBe('run(a: number | undefined, b: string): void')
  expect(item('accept')?.signature).toBe('accept(data: Payload | undefined, name: string): void')
  expect(item('infer')?.signature).toBe('infer(level, name: string): void')
  const send = item('send')
  expect(send?.signature).toBe('send(read: (() => Payload) | undefined, data: Payload, retries?: number): void')
  expect(send?.signatureLinks?.map(link => [send.signature?.slice(link.start, link.end), link.target])).toEqual([
    ['Payload', item('Payload')?.id], ['Payload', item('Payload')?.id],
  ])
})

it('retains new calls of implicit subclasses through their inherited constructor without changing the target', () => {
  const full = scan(`
    interface Context { api: { run(): void } }
    declare const ctx: Context
    export class Base { constructor() { ctx.api.run() } }
    class Middle extends Base {}
    class Derived extends Middle {}
    function entry() { new Derived() }
    function top() { entry() }
  `)
  const service = full.declarations.find(item => item.name === 'Context')?.id
  const base = full.declarations.find(item => item.name === 'Base')
  const derived = full.declarations.find(item => item.name === 'Derived')
  const ctor = base && full.snapshot.membersOf(base.id).find(item => item.kind === 'constructor')
  if (!service || !derived || !ctor) throw new Error('Missing inheritance fixture')
  const graph = apiGraph({ ...full, domains: { service } }, [])
  const name = (id?: string) => full.snapshot.declaration(id ?? '')?.name
  expect(graph.uses.map(use => [name(use.container), use.kind, name(use.target)])).toEqual([
    ['constructor', 'call', 'run'], ['entry', 'new', 'Derived'], ['top', 'call', 'entry'],
  ])
  expect(graph.uses[1]).toMatchObject({ target: derived.id, signatureTarget: ctor.id })
  expect(full.snapshot.inheritedConstructionsOf(ctor.id)).toEqual([full.snapshot.calls[1]])
  expect(full.snapshot.callersOf(ctor.id)).toEqual([])
})

it('keeps construct signature dependencies distinct from value targets and inherited construction', () => {
  const full = scan(`
    interface Context { api: { run(): void } }
    declare const ctx: Context
    export class Base { constructor() { ctx.api.run() } }
    class Unrelated {}
    class Implementation implements Base {}
    class Override extends Base { constructor() { return {} } }
    class Child extends Override {}
    function parameter(Ctor: typeof Base) { new Ctor() }
    function asserted() { new (Unrelated as typeof Base)() }
    function implemented() { new (Implementation as typeof Base)() }
    function retyped() { new (Child as typeof Base)() }
    function union(Ctor: typeof Base | typeof Unrelated) { new Ctor() }
    function caller() { asserted(); implemented() }
  `)
  const service = full.declarations.find(item => item.name === 'Context')?.id
  if (!service) throw new Error('Missing inheritance fixture')
  const graph = apiGraph({ ...full, domains: { service } }, [])
  const name = (id?: string) => full.snapshot.declaration(id ?? '')?.name
  expect(graph.uses.map(use => name(use.target))).toEqual([
    'run', undefined, 'Unrelated', 'Implementation', 'Child', 'asserted', 'implemented',
  ])
  const base = full.declarations.find(item => item.name === 'Base')
  const ctor = base && full.snapshot.membersOf(base.id).find(item => item.kind === 'constructor')
  if (!ctor) throw new Error('Missing base constructor')
  expect(full.snapshot.inheritedConstructionsOf(ctor.id)).toEqual([])
  const constructions = graph.uses.filter(use => use.kind === 'new')
  expect(constructions.map(use => name(use.container))).toEqual(['parameter', 'asserted', 'implemented', 'retyped'])
  expect(constructions.map(use => use.signatureTarget)).toEqual(Array(4).fill(ctor.id))
  expect(constructions[0]).toMatchObject({ reason: 'unresolved' })
  const union = full.uses.find(use => name(use.container) === 'union')
  expect(union?.target).toBeUndefined()
  expect(union?.signatureTarget).toBeUndefined()
})

it.each([
  { middle: '', derived: 'constructor() { super() }', target: 'constructor', superTarget: 'Middle' },
  { middle: 'constructor() { super() }', derived: '', target: 'Derived', superTarget: 'constructor' },
])('retains explicit super and implicit construction across another subclass: $target/$superTarget', ({ middle, derived, target, superTarget }) => {
  const full = scan(`
    interface Context { api: { run(): void } }
    declare const ctx: Context
    export class Base { constructor() { ctx.api.run() } }
    class Middle extends Base { ${middle} }
    class Derived extends Middle { ${derived} }
    function entry() { new Derived() }
    function top() { entry() }
  `)
  const service = full.declarations.find(item => item.name === 'Context')?.id
  if (!service) throw new Error('Missing context')
  const graph = apiGraph({ ...full, domains: { service } }, [])
  const name = (id?: string) => full.snapshot.declaration(id ?? '')?.name
  expect(graph.uses.map(use => [name(use.container), use.kind, name(use.target)])).toEqual([
    ['constructor', 'call', 'run'], ['constructor', 'super', superTarget], ['entry', 'new', target], ['top', 'call', 'entry'],
  ])
})

it('resolves class aliases in extends and retains parameter construct signatures separately', () => {
  const full = scan(`
    interface Context { api: { run(): void } }
    declare const ctx: Context
    export class Base { constructor() { ctx.api.run() } }
    const Alias = Base
    const Wrapped = (Alias as typeof Base)
    class Derived extends Wrapped {}
    function entry() { new Derived() }
    function top() { entry() }
    function borrow(Ctor: typeof Base) {
      class Other extends Ctor {}
      return new Other()
    }
  `)
  const context = full.declarations.find(item => item.name === 'Context')
  const base = full.declarations.find(item => item.name === 'Base')
  const derived = full.declarations.find(item => item.name === 'Derived')
  if (!context || !base || !derived) throw new Error('Missing class alias fixture')
  expect(derived.heritage).toEqual([{ kind: 'extends', target: base.id }])
  const graph = apiGraph({ ...full, domains: { service: context.id } }, [])
  const name = (id?: string) => full.snapshot.declaration(id ?? '')?.name
  expect(graph.uses.map(use => [name(use.container), name(use.target)])).toEqual([
    ['constructor', 'run'], ['entry', 'Derived'], ['top', 'entry'],
    ['borrow', 'Other'],
  ])
  expect(derived.signature).toBe('class Derived extends Wrapped')
  const borrowed = graph.uses.find(use => name(use.container) === 'borrow')
  expect(borrowed?.signatureTarget).toBe(full.snapshot.membersOf(base.id).find(item => item.kind === 'constructor')?.id)
  expect(full.declarations.find(item => item.name === 'Other')?.heritage ?? []).toEqual([])
})
