/** Compare the content-addressed Session graph without loading the reviewed code. */
import { parse } from 'yaml'
import { z } from 'zod'
import { distinct, field } from './json.ts'
import type { PersistedRoot, Report, SchemaField, SourcePair } from './types.ts'

const ref = z.string().min(1)
const prop = z.object({
  name: z.string(),
  type: ref,
  optional: z.boolean(),
  compatibility: z.unknown().optional(),
})
const node = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('primitive'), type: z.string() }),
  z.object({ kind: z.literal('opaque'), reason: z.string() }),
  z.object({ kind: z.literal('literal'), value: z.union([z.string(), z.number(), z.boolean()]) }),
  z.object({ kind: z.literal('array'), element: ref }),
  z.object({ kind: z.literal('union'), types: z.array(ref) }),
  z.object({
    kind: z.literal('tuple'),
    elements: z.array(z.object({ type: ref, optional: z.boolean(), rest: z.boolean() })),
  }),
  z.object({
    kind: z.literal('object'),
    properties: z.array(prop),
    indices: z.array(z.object({ key: ref, value: ref })),
  }),
])
const root = z.object({ key: z.string(), digest: ref, surface: z.boolean().optional(), kind: z.string() })
const graph = z.object({
  formatVersion: z.union([z.literal(1), z.literal(2)]),
  roots: z.array(root),
  nodes: z.record(z.string(), node),
})
type Graph = z.infer<typeof graph>
type Node = z.infer<typeof node>
const inventory = 'docs/persistence-schema.json'
const decisionFile = z.object({
  changes: z.array(z.object({ root: z.string(), after: z.string().nullable(), decision: z.string() })),
})
const empty: Graph = { formatVersion: 2, roots: [], nodes: {} }

function get(g: Graph, key: string): Node {
  const value = g.nodes[key]
  if (!Object.hasOwn(g.nodes, key) || !value) throw new Error(`Unknown type node ${key}`)
  return value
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
function tag(g: Graph, id: string) {
  const n = get(g, id)
  if (n.kind === 'literal') return JSON.stringify(n.value)
  if (n.kind !== 'object') return
  for (const name of ['kind', 'type', 'role', 'form']) {
    const prop = n.properties.find(p => p.name === name && !p.optional)
    if (!prop) continue
    const t = get(g, prop.type)
    if (t.kind === 'literal') return name + '=' + JSON.stringify(t.value)
  }
}

/** Unchanged nodes share a digest. Follow changed edges and stop cycles on the current path only. */
function fieldsFor(before: Graph, after: Graph, a?: string, b?: string) {
  const out: SchemaField[] = []
  const ancestors = new Set<string>()
  const walk = (l: string | undefined, r: string | undefined, path: string) => {
    if (l === r) return
    const key = JSON.stringify([l, r])
    if (ancestors.has(key)) return
    if (ancestors.size > 150 || out.length > 10000)
      throw new Error('Type graph is too large for the field comparison')
    const x = l ? get(before, l) : undefined,
      y = r ? get(after, r) : undefined
    if (!x || !y || x.kind !== y.kind) {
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
          const presence = (a ?? b)?.optional ? 'Optional' : 'Required'
          out.push(
            field(
              where,
              presence + (b ? ' added' : ' removed'),
              describe(before, a?.type),
              describe(after, b?.type),
            ),
          )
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
      for (let i = 0; i < Math.max(x.indices.length, y.indices.length); i++) {
        walk(x.indices[i]?.key, y.indices[i]?.key, path + '[key]')
        walk(x.indices[i]?.value, y.indices[i]?.value, path + '[value]')
      }
    } else if (x.kind === 'union' && y.kind === 'union') {
      const oldIds = x.types.filter(id => !y.types.includes(id))
      const next = new Set(y.types.filter(id => !x.types.includes(id)))
      for (const old of oldIds) {
        const name = tag(before, old)
        const candidates = [...next].filter(id => name && name === tag(after, id))
        const same =
          candidates.length === 1 && oldIds.filter(k => name === tag(before, k)).length === 1
            ? candidates[0]
            : undefined
        if (same) next.delete(same)
        walk(old, same, path + '[' + (name ?? old) + ']')
      }
      for (const id of next) walk(undefined, id, path + '[' + (tag(after, id) ?? id) + ']')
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
 * @param base - Original revision or document.
 * @param head - Revised revision or document.
 * @param file - Index of the corresponding patch.
 * @returns Changed roots and the revised root count.
 */
export function comparePersistence(base: string, head: string, file: number) {
  const before = base ? graph.parse(JSON.parse(base)) : empty
  const after = head ? graph.parse(JSON.parse(head)) : empty
  const toMap = (g: Graph) => {
    const map = new Map(g.roots.map(r => [r.key, r]))
    if (map.size !== g.roots.length) throw new Error('Duplicate persistence root')
    return map
  }
  const left = toMap(before),
    right = toMap(after)
  const roots: PersistedRoot[] = []
  for (const name of new Set([...left.keys(), ...right.keys()])) {
    const a = left.get(name),
      b = right.get(name)
    if (!distinct(a, b)) continue
    const fields = fieldsFor(before, after, a?.digest.slice(0, 16), b?.digest.slice(0, 16))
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
  return { roots, total: after.roots.length }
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
        scope: 'Persistence',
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
      !f.path.startsWith('docs/persistence-changes/') ||
      !f.path.endsWith('.md') ||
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
          scope: 'Persistence',
          file,
          message: err instanceof Error ? err.message : 'Cannot parse compatibility record',
        })
      }
    }
  })
}
