/**
 * Runtime type entries of the Cordis catalog, and the graph ids of the catalog
 * entries they are resolved from, over an in-memory workspace whose packages
 * declare overlapping type names.
 */

import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { CordisCatalogProjector, projectCordisCatalog } from '../src/cordis-catalog.ts'
import type { CordisCatalogModel, CordisCatalogPolicy, EventEntry, ServiceMethodEntry } from '../src/cordis-catalog.ts'
import type { SourceDeclarationModel } from '../src/model/model.ts'
import { emptyWorkspace, useMemoryWorkspaces } from './type-model-workspace.ts'

vi.mock('node:fs', async (importOriginal) => {
  const { memoryFileSystem } = await import('./type-model-workspace.ts')
  return memoryFileSystem(await importOriginal<typeof import('node:fs')>())
})

useMemoryWorkspaces()

const POLICY: CordisCatalogPolicy = {
  linkedTypePages: {},
  foundationTypeNames: new Set([
    'Beta.Shared', 'Bot', 'Error', 'Extended', 'Holder', 'Local', 'Pair', 'Phase', 'Session', 'Settings', 'Shared', 'Twice',
  ]),
  typeLinkExemptions: {},
  inheritedEvents: [],
  inheritedServices: [],
}

/** Documented fixture method: `name(parameters): returns` with a description and its block tags. */
function method(signature: string): string {
  const parameters = [...signature.matchAll(/\((\w+):/gu)].map(([, name = '']) => `   * @param ${name} - the input.\n`)
  return `  /**\n   * Fixture method.\n${parameters.join('')}   * @returns the fixture value.\n   */\n  ${signature} { throw new globalThis.Error('fixture') }\n`
}

const SOURCES: Readonly<Record<string, string>> = {
  'vendor/im/core/src/index.ts': `/** An IM conversation, unrelated to the packages' Session. */
export interface Session { readonly channel: string }
/** An IM bot account. */
export interface Bot { readonly id: string }
/** Delivery phase of an IM message. */
export enum Phase { Queued, Sent }
`,
  'packages/core/alpha/src/index.ts': `import { Service } from '@deepseek-ai/cordis'

export interface Shared { readonly alpha: string }
export interface Idle { readonly alpha: true }
export interface Pair { readonly left: string }
export interface Nested { readonly depth: number }
export interface Holder { readonly nested: Nested }
export interface Labeled { readonly alpha: string }
export interface Extended { readonly base: string }
export interface Twice { readonly first: string }
export interface Twice { readonly second: string }
export interface Local { readonly alpha: string }
export interface Session { readonly alpha: string }
export interface Error { readonly code: string }
export interface Settings { readonly retries: number }
export type Phase = 'draft' | 'final'

/** Alpha fixture service. */
export class AlphaService extends Service {
  /** The labeled record. */
  readonly labeled: Labeled = { alpha: 'label' }

${['shared(): Shared', "idle(): 'Idle'", 'pair(): Pair', 'holder(): Holder', 'extended(): Extended', 'twice(): Twice',
  'session(): Session', 'error(): Error', 'settings(): Settings', 'phase(): Phase', 'same<T>(value: T): T'].map(method).join('\n')}}

declare module '@deepseek-ai/cordis' {
  interface Context { alpha: AlphaService }
}
`,
  'packages/core/beta/src/index.ts': `export interface Shared { readonly beta: number }
export interface Idle { readonly beta: true }
export interface Pair { readonly right: number }
export interface Nested { readonly beta: boolean }
export interface Labeled { readonly beta: string }
export interface Extended { readonly beta: boolean }
export interface Twice { readonly beta: boolean }
export interface Local { readonly beta: number }
export interface Session { readonly beta: number }
export interface Error { readonly beta: string }
export interface Settings { readonly beta: boolean }

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * Beta paired a value.
     * @param pair - the beta pair.
     * @mode emit
     */
    'beta/paired'(pair: Pair): void
  }
}
`,
  'packages/core/gamma/src/index.ts': `import { Service } from '@deepseek-ai/cordis'
import type * as Beta from '@fixture/beta'
import type { Bot, Phase, Session } from '@fixture/im-core'

interface Local { readonly gamma: string }

/** A value named like the indexed Settings types. */
export const Settings = { retries: 1 }

/** Gamma fixture service. */
export class GammaService extends Service {
${['local(): Local', 'qualified(): Beta.Shared', "imported(): import('@fixture/alpha').Shared",
  "module(): typeof import('@fixture/alpha')", 'settings(): typeof Settings', 'failure(): Error',
  'conversation(): Session', 'bot(): Bot', 'phase(): Phase'].map(method).join('\n')}}

declare module '@deepseek-ai/cordis' {
  interface Context { gamma: GammaService }
}

declare module '@fixture/alpha' {
  interface Extended { readonly added: number }
}
`,
}

/** Package roots and names of the fixture projects, in aggregate order. */
const PROJECTS: readonly (readonly [root: string, name: string])[] = [
  ['packages/core/alpha', '@fixture/alpha'],
  ['packages/core/beta', '@fixture/beta'],
  ['packages/core/gamma', '@fixture/gamma'],
  ['vendor/im/core', '@fixture/im-core'],
]

function write(root: string, path: string, content: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), content)
}

/** Materialize three Host packages and one vendored package that declare overlapping type names. */
function sameNameWorkspace(overrides: Readonly<Record<string, string>> = {}): string {
  const root = emptyWorkspace('cordis-catalog-same-name-')
  write(root, 'package.json', JSON.stringify({ name: '@fixture/workspace', private: true, type: 'module' }))
  write(root, 'cordis.d.ts', [
    "declare module '@deepseek-ai/cordis' {",
    '  export class Service { protected readonly __service?: never }',
    '  export interface Context {}',
    '  export interface Events {}',
    '}',
    '',
  ].join('\n'))
  write(root, 'tsconfig.base.json', JSON.stringify({
    compilerOptions: {
      target: 'ES2024',
      lib: ['ES2024'],
      module: 'ESNext',
      moduleResolution: 'Bundler',
      strict: true,
      composite: true,
      noEmit: true,
      baseUrl: '.',
      allowImportingTsExtensions: true,
      ignoreDeprecations: '6.0',
      types: [],
      paths: {
        '@deepseek-ai/cordis': ['./cordis.d.ts'],
        ...Object.fromEntries(PROJECTS.map(([path, name]) => [name, [`./${path}/src/index.ts`]])),
      },
      skipLibCheck: true,
    },
  }))
  write(root, 'tsconfig.host.json', JSON.stringify({
    extends: './tsconfig.base.json',
    files: [],
    references: PROJECTS.map(([path]) => ({ path: `./${path}` })),
  }))
  for (const [path, name] of PROJECTS) {
    write(root, `${path}/package.json`, JSON.stringify({
      name,
      private: true,
      type: 'module',
      exports: { '.': { types: './lib/types/index.d.ts', default: './lib/index.js' } },
    }))
    write(root, `${path}/tsconfig.json`, JSON.stringify({
      extends: `${path.split('/').map(() => '..').join('/')}/tsconfig.base.json`,
      compilerOptions: { rootDir: 'src', outDir: 'lib/types' },
      include: ['src'],
    }))
  }
  for (const [path, source] of Object.entries({ ...SOURCES, ...overrides })) write(root, path, source)
  return root
}

/** Read the `TYPE_API` entries of a rendered runtime catalog by name. */
function typeEntries(rendered: string): Map<string, string> {
  const types = new Map<string, string>()
  for (const [, name = '', text = ''] of rendered.matchAll(/^ {4}name: '([^']*)',\n {4}declaration: '((?:[^'\\]|\\.)*)',$/gmu)) {
    types.set(name, text.replace(/\\(.)/gu, (_, escaped: string) => (escaped === 'n' ? '\n' : escaped)))
  }
  return types
}

/** Name of the method or property that one catalog signature declares. */
function memberName(entry: ServiceMethodEntry): string | undefined {
  return /^(?:readonly\s+)?(\w+)/u.exec(entry.signature)?.[1]
}

const ALPHA = {
  Shared: 'export interface Shared {\n    readonly alpha: string;\n}',
}

describe('Cordis runtime types that several indexed declarations share', { timeout: 60_000 }, () => {
  let projector: CordisCatalogProjector
  let model: CordisCatalogModel

  beforeAll(() => {
    ({ projector, model } = projectCordisCatalog(sameNameWorkspace(), POLICY))
  })

  /** Render the runtime type entries reached from the named methods and events of the analyzed model. */
  const render = (
    methods: Readonly<Record<string, readonly string[]>>,
    events: readonly string[] = [],
    extra: { readonly methods?: readonly ServiceMethodEntry[]; readonly events?: readonly EventEntry[] } = {},
  ): Map<string, string> => typeEntries(projector.renderRuntimeApi({
    services: model.services
      .filter(service => Object.hasOwn(methods, service.key))
      .map(service => ({
        ...service,
        methods: [
          ...service.methods.filter(entry => methods[service.key]?.includes(memberName(entry) ?? '')),
          ...(service.key === 'alpha' ? extra.methods ?? [] : []),
        ],
      })),
    events: [...model.events.filter(event => events.includes(event.name)), ...extra.events ?? []],
  }))

  it('records the graph member of each analyzed method and property and the listener type of each event', () => {
    expect(model.services.flatMap(service => service.methods).filter(entry => entry.member === undefined)).toEqual([])
    expect(model.services.find(service => service.key === 'alpha')?.methods.map(entry => entry.kind))
      .toEqual(['property', ...Array.from({ length: 11 }, () => 'method')])
    expect(model.events.map(event => [event.name, typeof event.signatureType])).toEqual([['beta/paired', 'string']])
  })

  it('shows the declaration that a service signature references', () => {
    expect(render({ alpha: ['shared', 'same'] }).get('Shared')).toBe(ALPHA.Shared)
  })

  it('omits a name that no graph reference reaches, even when a signature contains the word', () => {
    expect(model.services.find(service => service.key === 'alpha')?.methods.map(entry => entry.signature))
      .toContain("idle(): 'Idle'")
    expect(render({ alpha: ['idle'] }).has('Idle')).toBe(false)
  })

  it('omits a name whose references reach two distinct declarations', () => {
    expect(render({ alpha: ['pair'] }).get('Pair')).toBe('export interface Pair {\n    readonly left: string;\n}')
    expect(render({}, ['beta/paired']).get('Pair')).toBe('export interface Pair {\n    readonly right: number;\n}')
    expect(render({ alpha: ['pair'] }, ['beta/paired']).has('Pair')).toBe(false)
  })

  it('resolves a name that only an included declaration references, and a documented property', () => {
    const types = render({ alpha: ['holder', 'labeled'] })

    expect(types.get('Holder')).toBe('export interface Holder {\n    readonly nested: Nested;\n}')
    expect(types.get('Nested')).toBe('export interface Nested {\n    readonly depth: number;\n}')
    expect(types.get('Labeled')).toBe('export interface Labeled {\n    readonly alpha: string;\n}')
  })

  it('resolves qualified names and import types to the declaration they name', () => {
    expect(render({ gamma: ['qualified'] }).get('Shared')).toBe('export interface Shared {\n    readonly beta: number;\n}')
    expect(render({ gamma: ['imported', 'module'] }).get('Shared')).toBe(ALPHA.Shared)
    expect(render({ alpha: ['shared'], gamma: ['qualified'] }).has('Shared')).toBe(false)
  })

  it('shows the indexed part of a merged interface, and omits a name whose resolved declaration has no single indexed text', () => {
    expect(render({ alpha: ['extended'] }).get('Extended')).toBe('export interface Extended {\n    readonly base: string;\n}')
    expect(render({ alpha: ['twice'] }).has('Twice')).toBe(false)
    expect(render({ gamma: ['local'] }).has('Local')).toBe(false)
  })

  it('ignores references to same-named declarations that the catalog never indexes', () => {
    expect(render({ gamma: ['conversation', 'bot', 'failure'] })).toEqual(new Map())
    expect(render({ alpha: ['session'], gamma: ['conversation'] }).get('Session'))
      .toBe('export interface Session {\n    readonly alpha: string;\n}')
    expect(render({ alpha: ['error'], gamma: ['failure'] }).get('Error'))
      .toBe('export interface Error {\n    readonly code: string;\n}')
  })

  it('omits a name that a reference may denote without the graph resolving it', () => {
    expect(render({ alpha: ['phase'] }).get('Phase')).toBe("export type Phase = 'draft' | 'final';")
    expect(render({ alpha: ['phase'], gamma: ['phase'] }).has('Phase')).toBe(false)
    expect(render({ alpha: ['settings'] }).get('Settings')).toBe('export interface Settings {\n    readonly retries: number;\n}')
    expect(render({ alpha: ['settings'], gamma: ['settings'] }).has('Settings')).toBe(false)
    expect(render({ gamma: ['settings'] }).has('Settings')).toBe(false)
  })

  it('omits a shared name that a signature without a graph root mentions', () => {
    const peek: ServiceMethodEntry = { signature: 'peek(): Shared | Holder', jsDoc: '/** Peek. */' }
    const manual: EventEntry = {
      name: 'manual/shared',
      scope: 'manual',
      signature: "'manual/shared'(value: Shared): void",
      jsDoc: '/**\n * Manual.\n * @mode emit\n */',
      mode: 'emit',
      doc: 'Manual.',
      source: 'packages/core/manual/src/index.ts:1',
    }

    expect(render({ alpha: ['shared'] }, [], { methods: [peek] }).has('Shared')).toBe(false)
    expect(render({ alpha: ['shared'] }, [], { events: [manual] }).has('Shared')).toBe(false)
    expect(render({ alpha: [] }, [], { methods: [peek] }).has('Holder')).toBe(true)
  })
})

describe('Cordis catalog entry validation', { timeout: 60_000 }, () => {
  it('rejects a service method without JSDoc', () => {
    const path = 'packages/core/alpha/src/index.ts'
    const source = (SOURCES[path] ?? '').replace(
      'export class AlphaService extends Service {\n',
      "export class AlphaService extends Service {\n  bare(): Shared { return { alpha: 'bare' } }\n\n",
    )

    expect(() => projectCordisCatalog(sameNameWorkspace({ [path]: source }), POLICY))
      .toThrow(/service method ctx\.alpha\.bare \(packages\/core\/alpha\/src\/index\.ts:\d+\) has no JSDoc\./u)
  })

  it('rejects an event without an @mode tag', () => {
    const path = 'packages/core/beta/src/index.ts'
    const source = (SOURCES[path] ?? '').replace('     * @mode emit\n', '')

    expect(() => projectCordisCatalog(sameNameWorkspace({ [path]: source }), POLICY))
      .toThrow(/event 'beta\/paired' \(packages\/core\/beta\/src\/index\.ts:\d+\) is missing an @mode tag/u)
  })
})

describe('Cordis runtime type candidates', () => {
  it('keeps package sources and vendored enums of the projected face and truncates long declarations', () => {
    const declaration = (
      name: string,
      file: string,
      overrides: Partial<SourceDeclarationModel> = {},
    ): SourceDeclarationModel => ({
      face: 'host',
      package: '@fixture/candidates',
      name,
      kind: 'interface',
      location: { file, line: 1, column: 1 },
      text: `export interface ${name} {}`,
      ...overrides,
    })
    const projector = new CordisCatalogProjector({ face: 'host', packages: [], graph: { declarations: [], nodes: [] } }, [
      declaration('ClientOnly', 'packages/core/candidates/src/index.ts', { face: 'client' }),
      declaration('Built', 'packages/core/candidates/lib/index.ts'),
      declaration('VendorShape', 'vendor/candidates/src/index.ts'),
      declaration('VendorState', 'vendor/candidates/src/index.ts', { kind: 'enum', text: 'export enum VendorState {}' }),
      declaration('ScriptState', 'scripts/candidates.ts', { kind: 'enum', text: 'export enum ScriptState {}' }),
      declaration('Wide', 'packages/core/candidates/src/index.ts', { text: 'export interface Wide { readonly first: string }' }),
    ], { ...POLICY, runtimeDeclarationMaxChars: 26 })
    const types = typeEntries(projector.renderRuntimeApi({
      services: [{
        key: 'candidates',
        type: 'Candidates',
        abstract: false,
        doc: 'Candidates.',
        source: 'packages/core/candidates/src/index.ts:1',
        methods: [{ signature: 'peek(): ClientOnly | Built | VendorShape | VendorState | ScriptState | Wide', jsDoc: '' }],
      }],
      events: [],
    }))

    expect([...types]).toEqual([
      ['VendorState', 'export enum VendorState {}'],
      ['Wide', 'export interface Wide { re /* …truncated — full shape in source */'],
    ])
  })
})
