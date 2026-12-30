/** Unit tests for `scripts/verify-cordis-internal-events.ts`. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  CORDIS_INTERNAL_EVENTS_ALLOWLIST,
  findCordisInternalEventUses,
  readCordisInternalEventAllowlist,
  scanCordisInternalEventUses,
  verifyCordisInternalEvents,
} from './verify-cordis-internal-events.ts'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function fixture(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'dsh-verify-cordis-internal-events-'))
  roots.push(root)
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    writeFileSync(join(root, file), text)
  }
  return root
}

function allowlist(entries: unknown): string {
  return `${JSON.stringify(entries, null, 2)}\n`
}

const use = 'packages/group/example/src/index.ts'
const oneUse = "ctx.on('internal/status', listener)\n"
const entry = { file: use, event: 'internal/status', reason: 'reports global service state' }

describe('findCordisInternalEventUses', () => {
  it('finds literal internal events on every Cordis event API method', () => {
    const source = [
      "ctx.on('internal/status', listener)",
      "ctx.once('internal/plugin', listener)",
      "ctx.emit('internal/commit', fiber, config)",
      "ctx.parallel({}, 'internal/service', name, value)",
      "ctx.serial('internal/get', ctx, name, error, next)",
      "ctx.bail('internal/listener', name, listener, prepend)",
      "ctx.waterfall('internal/set', ctx, name, value, error, next)",
    ].join('\n')
    expect(findCordisInternalEventUses(use, source).map(found => `${String(found.line)} ${found.event} ${found.method}`)).toEqual([
      '1 internal/status on',
      '2 internal/plugin once',
      '3 internal/commit emit',
      '4 internal/service parallel',
      '5 internal/get serial',
      '6 internal/listener bail',
      '7 internal/set waterfall',
    ])
  })

  it('treats a null first argument as an explicit thisArg', () => {
    expect(findCordisInternalEventUses(use, "ctx.emit(null, 'internal/plugin', ctx.fiber)").map(found => found.event))
      .toEqual(['internal/plugin'])
  })

  it('finds substitution-free template literals, element access, and a destructured method', () => {
    const source = [
      'ctx.on(`internal/status`, listener)',
      "ctx['on']('internal/plugin', listener)",
      "const { once } = ctx\nonce('internal/service', listener)",
    ].join('\n')
    expect(findCordisInternalEventUses(use, source).map(found => `${String(found.line)} ${found.event} ${found.method}`)).toEqual([
      '1 internal/status on',
      '2 internal/plugin on',
      '4 internal/service once',
    ])
  })

  it('excludes internal/update and non-event calls', () => {
    const source = [
      "ctx.on('internal/update', listener)",
      "ctx.waterfall('internal/update', fiber, next)",
      "ctx.on('session/event', listener)",
      "ctx.emit('session/event', 'internal/status')",
      "ctx.waterfall('session/event', ctx, name, 'internal/status')",
      "ctx.emit(name, 'internal/status')",
      "requireBuiltin('internal/modules/esm/loader')",
      "const data = { name: 'internal/status' }",
      "const event = 'internal/status'",
      "// ctx.on('internal/status', listener)",
    ].join('\n')
    expect(findCordisInternalEventUses(use, source)).toEqual([])
  })

  it('does not exempt internal/config', () => {
    expect(findCordisInternalEventUses(use, "ctx.on('internal/config', listener)").map(found => found.event))
      .toEqual(['internal/config'])
  })

  it('does not see assembled or computed event names', () => {
    const source = [
      "ctx.on('internal/' + 'status', listener)",
      "const event = 'internal/status'\nctx.on(event, listener)",
      'ctx.on(`internal/${kind}`, listener)',
    ].join('\n')
    expect(findCordisInternalEventUses(use, source)).toEqual([])
  })
})

describe('scanCordisInternalEventUses', () => {
  it('includes .js and .mjs production entries', () => {
    const root = fixture({
      'packages/group/example/src/index.js': "ctx.on('internal/status', listener)\n",
      'packages/group/example/src/index.mjs': "ctx.on('internal/status', listener)\n",
    })
    expect(scanCordisInternalEventUses(root).map(found => `${found.file}:${String(found.line)} ${found.event}`)).toEqual([
      'packages/group/example/src/index.js:1 internal/status',
      'packages/group/example/src/index.mjs:1 internal/status',
    ])
  })
})

describe('verifyCordisInternalEvents', () => {
  it('accepts a use whose file and event are allowlisted', () => {
    const root = fixture({ [use]: oneUse, [CORDIS_INTERNAL_EVENTS_ALLOWLIST]: allowlist([entry]) })
    expect(verifyCordisInternalEvents(root)).toBe(1)
  })

  it('rejects a use outside the allowlist', () => {
    const root = fixture({ [use]: oneUse, [CORDIS_INTERNAL_EVENTS_ALLOWLIST]: allowlist([]) })
    expect(() => verifyCordisInternalEvents(root))
      .toThrow(/framework hooks[\s\S]*index\.ts:1 internal\/status \(on\)/)
  })

  it('rejects a use of a different internal event in an allowlisted file', () => {
    const root = fixture({
      [use]: "ctx.on('internal/plugin', listener)\n",
      [CORDIS_INTERNAL_EVENTS_ALLOWLIST]: allowlist([entry]),
    })
    expect(() => verifyCordisInternalEvents(root))
      .toThrow(/index\.ts:1 internal\/plugin \(on\)[\s\S]*no longer match a use[\s\S]*status/)
  })

  it('rejects a stale allowlist entry', () => {
    const root = fixture({
      [use]: "ctx.on('internal/status', listener)\n",
      [CORDIS_INTERNAL_EVENTS_ALLOWLIST]: allowlist([entry, { ...entry, event: 'internal/plugin' }]),
    })
    expect(() => verifyCordisInternalEvents(root)).toThrow(/no longer match a use[\s\S]*index\.ts internal\/plugin/)
  })

  it('rejects an empty source corpus', () => {
    const root = fixture({ [CORDIS_INTERNAL_EVENTS_ALLOWLIST]: allowlist([]) })
    expect(() => verifyCordisInternalEvents(root)).toThrow(/scanned an empty corpus/)
  })

  it.each([
    ['not an array', '{}', /must be an array/],
    ['an internal/update entry', allowlist([{ ...entry, event: 'internal/update' }]), /must name an internal event other than internal\/update/],
    ['a duplicate entry', allowlist([entry, entry]), /repeats packages\/group\/example\/src\/index\.ts internal\/status/],
    ['a missing reason', allowlist([{ ...entry, reason: ' ' }]), /needs a reason/],
    ['an absolute path', allowlist([{ ...entry, file: '/tmp/index.ts' }]), /invalid file/],
  ])('rejects an allowlist that is %s', (_label, text, pattern) => {
    const root = fixture({ [use]: oneUse, [CORDIS_INTERNAL_EVENTS_ALLOWLIST]: text })
    expect(() => readCordisInternalEventAllowlist(root)).toThrow(pattern)
  })

  it('passes on the current tree', () => {
    expect(() => verifyCordisInternalEvents()).not.toThrow()
  })
})
