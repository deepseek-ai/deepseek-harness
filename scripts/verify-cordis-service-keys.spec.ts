/** Unit tests for `scripts/verify-cordis-service-keys.ts`. */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  findInvalidCordisServiceKeys,
  findInvalidYamlServiceKeys,
  isValidCordisServiceKey,
  listConfigYamls,
} from './verify-cordis-service-keys.ts'

describe('isValidCordisServiceKey', () => {
  it('accepts single and colon-joined JavaScript identifiers', () => {
    expect(isValidCordisServiceKey('tools')).toBe(true)
    expect(isValidCordisServiceKey('$internal')).toBe(true)
    expect(isValidCordisServiceKey('_private1')).toBe(true)
    expect(isValidCordisServiceKey('remote:goals')).toBe(true)
    expect(isValidCordisServiceKey('std:server:proxy')).toBe(true)
  })

  it('rejects empty strings, dots, hyphens, slashes, leading/trailing/double colons, and digit-led segments', () => {
    for (const invalid of ['', 'remote.goals', 'foo-bar', 'a/b', 'a b', ':foo', 'foo:', 'foo::bar', '1abc', 'foo:2bar']) {
      expect(isValidCordisServiceKey(invalid)).toBe(false)
    }
  })
})

describe('findInvalidCordisServiceKeys', () => {
  it('detects dots, hyphens, slashes, and malformed colons across all Cordis declaration and access forms', () => {
    const source = `
declare module '@deepseek-ai/cordis' {
  interface Context {
    'connection.authentication': unknown
    'bad-key': unknown
    'connection:ok': unknown
  }
}

export const inject = ['remote', 'remote.goals', 'foo::bar', 'remote:ok']
export const PAGE_INJECT = ['remote.models', 'bad-model']

@Inject('foo.bar')
class Demo extends Service {
  static inject = { 'uiSession.sessionStatus': true, 'uiSession:ok': true }
  constructor(ctx: Context) {
    super(ctx, 'foo.bar')
    ctx.provide('remote.demo', {})
    ctx.provide(\`remote.\${name}\`, {})
    ctx.provide(\`depth-\${name}\`, {})
    ctx[Context.services].accessor('foo/acc', { get: () => 1 })
    ctx[Context.services].mixin('bar', { answer: 'session.answer' })
    ctx.isolate('foo-iso')
    ctx.intercept('foo:1bad', {})
    ctx.inject(['remote.dynamic'], () => {})
    ctx.get('remote.read')
    ctx[ClientContext.services].get('remote.alias')
    ctx.set('remote:write:', 1)
    const x = ctx['connection.authentication']
  }
}

const plugin = { inject: ['remote.obj', 'bad-obj'], apply() {} }
`
    const findings = findInvalidCordisServiceKeys('packages/demo/src/index.ts', source)
    expect(findings.map(f => [f.kind, f.key])).toEqual([
      ['Context augmentation', 'connection.authentication'],
      ['Context augmentation', 'bad-key'],
      ['const inject', 'remote.goals'],
      ['const inject', 'foo::bar'],
      ['const PAGE_INJECT', 'remote.models'],
      ['const PAGE_INJECT', 'bad-model'],
      ['@Inject', 'foo.bar'],
      ['static inject', 'uiSession.sessionStatus'],
      ['super(ctx, name)', 'foo.bar'],
      ['ctx.provide', 'remote.demo'],
      ['ctx.provide', '`remote.${name}`'],
      ['ctx.provide', '`depth-${name}`'],
      ['ctx.accessor', 'foo/acc'],
      ['ctx.mixin target', 'session.answer'],
      ['ctx.isolate', 'foo-iso'],
      ['ctx.intercept', 'foo:1bad'],
      ['ctx.inject', 'remote.dynamic'],
      ['ctx.get', 'remote.read'],
      ['ctx.get', 'remote.alias'],
      ['ctx.set', 'remote:write:'],
      ['ctx[key]', 'connection.authentication'],
      ['plugin inject', 'remote.obj'],
      ['plugin inject', 'bad-obj'],
    ])
  })

  it('treats an inject object passed to ctx.use as a Cordis plugin declaration', () => {
    const source = `
const basePlugin = { apply() {} }
function apply(ctx: Context) {
  ctx.use({ ...basePlugin, inject: ['remote.bad'] })
}
`
    const findings = findInvalidCordisServiceKeys('packages/demo/src/use-inject.ts', source)
    expect(findings).toEqual([
      { file: 'packages/demo/src/use-inject.ts', line: 4, kind: 'plugin inject', key: 'remote.bad' },
    ])
  })

  it('checks a file whose only service access is ctx.get', () => {
    // No declaration keyword, no `Context` token: the prefilter must still admit it.
    const findings = findInvalidCordisServiceKeys('packages/demo/src/get-only.ts', `export function read(c) {
  return c.ctx.get('session.persistence')
}
`)
    expect(findings).toEqual([
      { file: 'packages/demo/src/get-only.ts', line: 2, kind: 'ctx.get', key: 'session.persistence' },
    ])
  })

  it('checks a file whose only service access is an index read', () => {
    const findings = findInvalidCordisServiceKeys('packages/demo/src/index-read.ts', `export function read(c) {
  return c.ctx['session.read']
}
`)
    expect(findings).toEqual([
      { file: 'packages/demo/src/index-read.ts', line: 2, kind: 'ctx[key]', key: 'session.read' },
    ])
  })

  it('ignores valid colon-joined identifiers, template expressions, HTTP route intercepts, dsh.client manifests, UI slots, and non-Context maps', () => {
    const source = `
declare module '@deepseek-ai/cordis' {
  interface Context {
    'connection:authentication': unknown
    [Context.session]: unknown
  }
}

export const inject = ['remote', 'remote:goals', 'uiSession:sessionStatus']

function apply(ctx: Context, slots: any, agent: any, map: Map<string, string>) {
  const a = ctx.remote.goals
  const b = ctx.connection.authentication
  ctx.provide(\`remote:\${name}\`, {})
  ctx.connection.rpc.intercept('/api', endpoint => endpoint, async () => ({ ok: true }))
  const clientManifest = { platform: 'web', inject: ['@deepseek-ai/dsh-client-ui-primitives'] }
  const roster = [{ name: '@x/a', inject: ['@x/b'] }]
  slots.inject('conversation.chat.node', () => slots.register({ name: 'conversation.chat.node' }))
  agent.inject({ content: 'hello', source: { kind: 'a.b' } })
  map.get('a.b')
  map.set('a-b', 'c')
  const sources = { provide(_x: any) {} }
  sources.provide({ id: 'a.b' })
}
`
    expect(findInvalidCordisServiceKeys('packages/demo/src/clean.ts', source)).toEqual([])
  })
})

describe('findInvalidYamlServiceKeys', () => {
  it('detects non-conforming keys in inject, isolate, and intercept while allowing colon-joined identifiers', () => {
    const yaml = `
- id: sample
  name: '@deepseek-ai/demo'
  inject: [remote, 'remote.goals', 'bad-key', 'remote:ok']
  isolate:
    connection.authentication: true
    connection:ok: true
  intercept:
    foo/bar:
      flag: 1
`
    expect(findInvalidYamlServiceKeys('packages/demo/cordis.yml', yaml)).toEqual([
      { file: 'packages/demo/cordis.yml', line: 1, kind: 'yaml inject', key: 'remote.goals' },
      { file: 'packages/demo/cordis.yml', line: 1, kind: 'yaml inject', key: 'bad-key' },
      { file: 'packages/demo/cordis.yml', line: 1, kind: 'yaml isolate', key: 'connection.authentication' },
      { file: 'packages/demo/cordis.yml', line: 1, kind: 'yaml intercept', key: 'foo/bar' },
    ])
  })

  it('detects keys nested in insert rows, preset plugin lists, and include patches', () => {
    const yaml = `
- id: overlay
  insert:
    - id: inserted
      name: '@deepseek-ai/demo'
      inject: ['remote.goals']
- id: preset
  name: '@deepseek-ai/dsh-bundle-web-app'
  config:
    plugins:
      - id: preset-row
        name: '@deepseek-ai/demo'
        isolate:
          connection.authentication: true
- id: include
  name: '@deepseek-ai/cordis-plugin-include'
  config:
    patches:
      - id: patch-row
        insert:
          - id: nested
            name: '@deepseek-ai/demo'
            intercept:
              uiSession.sessionStatus: { tag: 1 }
`
    expect(findInvalidYamlServiceKeys('packages/bundle/web-app/cordis.patch.yml', yaml)).toEqual([
      { file: 'packages/bundle/web-app/cordis.patch.yml', line: 1, kind: 'yaml inject', key: 'remote.goals' },
      { file: 'packages/bundle/web-app/cordis.patch.yml', line: 1, kind: 'yaml isolate', key: 'connection.authentication' },
      { file: 'packages/bundle/web-app/cordis.patch.yml', line: 1, kind: 'yaml intercept', key: 'uiSession.sessionStatus' },
    ])
  })
})

describe('listConfigYamls', () => {
  it('discovers *.<name>.cordis.yml configs outside vendor and rejects their invalid keys', () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-verify-cordis-service-keys-'))
    try {
      mkdirSync(join(root, 'apps', 'cli', 'config', 'examples', 'mcp-memory'), { recursive: true })
      mkdirSync(join(root, 'vendor', 'pkg'), { recursive: true })
      const yaml = `- id: demo
  name: '@deepseek-ai/demo'
  inject: ['remote.legacyProbe']
`
      const file = 'apps/cli/config/examples/mcp-memory/engram.cordis.yml'
      writeFileSync(join(root, file), yaml)
      writeFileSync(join(root, 'vendor', 'pkg', 'hidden.cordis.yml'), yaml)

      expect(listConfigYamls(root)).toEqual([file])
      expect(findInvalidYamlServiceKeys(file, readFileSync(join(root, file), 'utf8'))).toEqual([
        { file, line: 1, kind: 'yaml inject', key: 'remote.legacyProbe' },
      ])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('findInvalidCordisServiceKeys — Symbol.for host receivers', () => {
  it('detects invalid keys through inline Symbol.for services and components receivers', () => {
    const source = `
const bad = () => {
  ctx[Symbol.for('cordis.services')].get('remote.symbol')
  ctx[Symbol.for('cordis.components')].get('remote.component')
  ctx[Symbol.for('cordis.services') as typeof Context.services].set('remote.cast', 1)
  ctx[Symbol.for('cordis.services')].mixin('bar', { answer: 'session.mixin' })
}
`
    expect(findInvalidCordisServiceKeys('packages/demo/src/index.ts', source).map(f => [f.kind, f.key])).toEqual([
      ['ctx.get', 'remote.symbol'],
      ['ctx.get', 'remote.component'],
      ['ctx.set', 'remote.cast'],
      ['ctx.mixin target', 'session.mixin'],
    ])
  })
})
