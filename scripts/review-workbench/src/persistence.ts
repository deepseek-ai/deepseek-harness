/** Compare the content-addressed Session graph without loading the reviewed code. */
import { parse } from 'yaml'
import { z } from 'zod'
import { parseSnapshot } from '../../persistence-snapshot.ts'
import { SCHEMA_NODE_KEY_LENGTH, type SerializedSchemaNode } from '../../persistence-schema-model.ts'
import { decision, inventory } from './paths.ts'
import { distinct, field } from './json.ts'
import type { PersistedField, PersistedObject, PersistedRoot, Report, SourcePair } from './types.ts'

type Graph = ReadonlyMap<string, SerializedSchemaNode>
const decisionFile = z.object({
  changes: z.array(z.object({ root: z.string(), after: z.string().nullable(), decision: z.string() })),
})
function get(g: Graph, key: string) {
  const node = g.get(key)
  if (!node) throw new Error('Unknown schema node ' + key)
  return node
}
function describe(g: Graph, k?: string, depth = 0): string | undefined {
  if (!k) return
  const n = get(g, k)
  if (depth >= 3) return n.kind
  switch (n.kind) {
    case 'literal':
      return JSON.stringify(n.value)
    case 'primitive':
      return n.type
    case 'opaque':
      return n.reason
    case 'array':
      return `${describe(g, n.element, depth + 1)}[]`
    case 'object':
      return (
        '{ ' +
        n.properties
          .map(p => p.name + (p.optional ? '?' : '') + ': ' + String(describe(g, p.type, depth + 1)))
          .join(', ') +
        ' }'
      )
    case 'tuple':
      return '[' + n.elements.map(e => describe(g, e.type, depth + 1)).join(', ') + ']'
    case 'union':
      return n.types.length > 6
        ? `${n.types.length} variants`
        : n.types.map(t => describe(g, t, depth + 1)).join(' | ')
  }
}
function uniqueSelectors(graph: Graph, ids: readonly string[]) {
  const selectors = new Map<string, string | undefined>()
  for (const id of ids) {
    const n = get(graph, id)
    if (n.kind !== 'object') continue
    let key = ''
    for (const name of ['kind', 'type', 'role', 'form', 'mode']) {
      const prop = n.properties.find(p => p.name === name && !p.optional)
      if (!prop) continue
      const t = get(graph, prop.type)
      if (t.kind === 'literal' && typeof t.value === 'string') key += '[' + name + '=' + JSON.stringify(t.value) + ']'
    }
    const duplicate = selectors.has(key)
    if (key) selectors.set(key, duplicate ? undefined : id)
  }
  return selectors
}

type Snapshot = ReturnType<typeof parseSnapshot>
function typeNames(snapshot: Snapshot | undefined) {
  const names = new Map<string, string | null>()
  for (const type of snapshot?.inventory.types ?? []) {
    if (!type.names.length) continue
    const owner = type.names.length === 1 ? type.names[0] : null
    names.set(type.digest.slice(0, SCHEMA_NODE_KEY_LENGTH), owner ?? null)
  }
  return names
}

interface NodePair {
  left: string
  right: string
}
interface ObjectPair extends NodePair {
  index: number
  owner: string
  variant?: string
}

/** A name is a display label. Only the same pair of graph nodes shares an edit. */
function comparison(old: Snapshot | undefined, next: Snapshot | undefined) {
  const previous = typeNames(old)
  const current = typeNames(next)
  const pairs = new Map<string, ObjectPair>()
  function identify(left: string, right: string, variant?: NodePair & { tag: string }) {
    let name = current.get(right)
    let prior = previous.get(left)
    let tag: string | undefined
    if (name === undefined && prior === undefined && variant) {
      name = current.get(variant.right)
      prior = previous.get(variant.left)
      tag = variant.tag
    }
    if (!name || name !== prior) return
    const key = JSON.stringify([left, right, name, tag])
    const known = pairs.get(key)
    if (known) return known.index
    const index = pairs.size
    pairs.set(key, { index, left, right, owner: name, ...(tag && { variant: tag }) })
    return index
  }
  const before: Graph = old?.nodes ?? new Map()
  const after: Graph = next?.nodes ?? new Map()
  return { before, after, pairs, identify }
}

/** Give context only for unchanged properties that another object changes in this comparison. */
function objectDiffs(diff: ReturnType<typeof comparison>, roots: PersistedRoot[]) {
  const names = new Set(roots.flatMap(root => root.fields.map(f => f.member?.name)))
  return [...diff.pairs.values()].map(({ left, right, owner, variant }) => {
    const object: PersistedObject = { owner, context: [] }
    if (variant) object.variant = variant
    const a = get(diff.before, left), b = get(diff.after, right)
    if (a.kind === 'object' && b.kind === 'object') {
      const old = new Map(a.properties.map(p => [p.name, p]))
      for (const p of b.properties) {
        if (names.has(p.name) && !distinct(old.get(p.name), p))
          object.context.push({ name: p.name, optional: p.optional, type: String(describe(diff.after, p.type)) })
      }
    }
    return object
  })
}

/** Unchanged nodes share a digest. Follow changed edges and stop cycles on the current path only. */
function fieldsFor(diff: ReturnType<typeof comparison>, a?: string, b?: string) {
  const { before, after } = diff
  const out: PersistedField[] = []
  const ancestors = new Set<string>()
  const selectors: string[] = []
  const walk = (l: string | undefined, r: string | undefined, path: string, variant?: NodePair & { tag: string }) => {
    if (l === r) return
    const key = JSON.stringify([l, r])
    if (ancestors.has(key)) return
    if (ancestors.size > 150 || out.length > 10000)
      throw new Error('Type graph is too large for the field comparison')
    const x = l ? get(before, l) : undefined,
      y = r ? get(after, r) : undefined
    if (!l || !r || !x || !y || x.kind !== y.kind) {
      const change = !y ? 'Removed' : 'Type'
      out.push(field(path, !x ? 'Added' : change, describe(before, l), describe(after, r)))
      return
    }
    ancestors.add(key)
    if (x.kind === 'array' && y.kind === 'array') walk(x.element, y.element, path + '[]')
    else if (x.kind === 'object' && y.kind === 'object') {
      const left = new Map(x.properties.map(p => [p.name, p])),
        right = new Map(y.properties.map(p => [p.name, p]))
      for (const name of new Set([...left.keys(), ...right.keys()])) {
        const a = left.get(name),
          b = right.get(name),
          where = path + '.' + name
        if (!a || !b) {
          const optional = Boolean((a ?? b)?.optional)
          const presence = optional ? 'Optional' : 'Required'
          const edit: PersistedField = field(where, presence + (b ? ' added' : ' removed'),
            describe(before, a?.type), describe(after, b?.type))
          const object = diff.identify(l, r, variant)
          if (object !== undefined) {
            edit.member = { object, name, optional }
            const selector = selectors.at(-1)
            if (selector) edit.member.selector = selector
          }
          out.push(edit)
          continue
        }
        if (a.optional !== b.optional)
          out.push(
            field(
              where,
              'Presence',
              a.optional ? 'optional' : 'required',
              b.optional ? 'optional' : 'required',
            ),
          )
        if (distinct(a.compatibility, b.compatibility))
          out.push(field(where, 'Reader policy', a.compatibility, b.compatibility))
        walk(a.type, b.type, where)
      }
      const oldIndex = new Map(x.indices.map(i => [i.key, i.value]))
      const newIndex = new Map(y.indices.map(i => [i.key, i.value]))
      for (const id of new Set([...oldIndex.keys(), ...newIndex.keys()])) {
        const old = oldIndex.get(id)
        const next = newIndex.get(id)
        if (old && next) walk(old, next, path + '[*]')
        else {
          const graph = old ? before : after
          walk(old, next, path + '[' + String(describe(graph, id)) + ']')
        }
      }
    } else if (x.kind === 'union' && y.kind === 'union') {
      const removed = new Set(x.types.filter(id => !y.types.includes(id)))
      const added = new Set(y.types.filter(id => !x.types.includes(id)))
      // Include unchanged siblings when checking whether a discriminator identifies one arm.
      const previous = uniqueSelectors(before, x.types)
      const current = uniqueSelectors(after, y.types)
      for (const [selector, old] of previous) {
        const next = current.get(selector)
        if (!old || !next || !removed.has(old) || !added.has(next)) continue
        removed.delete(old)
        added.delete(next)
        selectors.push(selector)
        walk(old, next, path + selector, { left: l, right: r, tag: selector })
        selectors.pop()
      }
      for (const [selector, id] of previous) {
        if (id && removed.delete(id)) walk(id, undefined, path + selector)
      }
      for (const [selector, id] of current) {
        if (id && added.delete(id)) walk(undefined, id, path + selector)
      }
      for (const old of removed) walk(old, undefined, path + '[' + old + ']')
      for (const next of added) walk(undefined, next, path + '[' + next + ']')
    } else if (x.kind === 'tuple' && y.kind === 'tuple') {
      for (let i = 0; i < Math.max(x.elements.length, y.elements.length); i++) {
        const old = x.elements[i],
          next = y.elements[i],
          where = path + '[' + String(i) + ']'
        if (old && next && (old.optional !== next.optional || old.rest !== next.rest))
          out.push(field(where, 'Tuple flags', old, next))
        walk(old?.type, next?.type, where)
      }
    } else out.push(field(path, 'Value', describe(before, l), describe(after, r)))
    ancestors.delete(key)
  }
  walk(a, b, '$')
  return out
}

/**
 * Follow changed nodes in the committed Session inventory.
 * @param base - Base Session inventory JSON or empty for an addition.
 * @param head - Head Session inventory JSON or empty for a removal.
 * @param file - Index of the corresponding patch.
 * @returns Changed roots, the revised root count and the named object pairs referenced by field edits.
 */
export function comparePersistence(base: string, head: string, file: number) {
  const before = base ? parseSnapshot(base, 'review') : undefined
  const after = head ? parseSnapshot(head, 'review') : undefined
  const left = new Map(before?.inventory.roots.map(r => [r.key, r]))
  const right = new Map(after?.inventory.roots.map(r => [r.key, r]))
  const diff = comparison(before, after)
  const roots: PersistedRoot[] = []
  for (const name of new Set([...left.keys(), ...right.keys()])) {
    const a = left.get(name),
      b = right.get(name)
    if (a?.digest === b?.digest && a?.surface === b?.surface) continue
    const fields = fieldsFor(diff,
      a?.digest.slice(0, SCHEMA_NODE_KEY_LENGTH), b?.digest.slice(0, SCHEMA_NODE_KEY_LENGTH))
    if (a && b && a.surface !== b.surface) fields.push(field('$', 'Surface', a.surface, b.surface))
    if (!fields.length) fields.push(field('$', 'Root digest', a?.digest, b?.digest))
    const line = (b ? head : base).split('\n').findIndex(l => l.includes(JSON.stringify(name))) + 1
    roots.push({
      name,
      before: a?.digest,
      after: b?.digest,
      source: { file, side: b ? 'head' : 'base', line },
      fields,
    })
  }
  return { roots, total: right.size, objects: objectDiffs(diff, roots) }
}

/**
 * Attach recorded decisions only when the root and new digest agree.
 * @param report - Report receiving the comparison.
 * @param pair - Original and revised Git blobs.
 */
export function analyzePersistence(report: Report, pair: SourcePair) {
  const files = report.files
  const dest = report.persistence
  const ix = files.findIndex(f => f.path === inventory || f.oldPath === inventory)
  if (ix >= 0) {
    try {
      Object.assign(
        dest,
        comparePersistence(pair.base.get(inventory) ?? '', pair.head.get(inventory) ?? '', ix),
      )
    } catch (err) {
      report.notices.push({
        scope: 'persistence',
        file: ix,
        message: err instanceof Error ? err.message : 'Unknown schema format',
      })
    }
  }
  files.forEach((f, file) => {
    if (
      !/^docs\/(?:experimental-)?persistence[-/]|\/session-persistence-sqlite\/(?:src\/schema\.ts|resources\/sql\/schema\/)/.test(
        f.path,
      )
    )
      return
    dest.artifacts.push(file)
    if (
      !decision.test(f.path) ||
      f.path.endsWith('.zh.md')
    )
      return
    const doc = pair.head.get(f.path)
    if (!doc) return
    for (const m of doc.matchAll(/^\x60{3}yaml persistence-change\s*\n([\s\S]*?)^\x60{3}/gm)) {
      try {
        const meta = decisionFile.parse(parse(m[1] ?? '', { maxAliasCount: 0 }))
        for (const d of meta.changes) {
          const row = dest.roots.find(r => r.name === d.root && r.after === (d.after ?? undefined))
          if (!row) continue
          const line = doc.split('\n').findIndex(l => l.includes('root:') && l.includes(d.root)) + 1
          row.decision = { value: d.decision, source: { file, side: 'head', line } }
        }
      } catch (err) {
        report.notices.push({
          scope: 'persistence',
          file,
          message: err instanceof Error ? err.message : 'Cannot parse compatibility record',
        })
      }
    }
  })
}
