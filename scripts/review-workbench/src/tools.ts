/** Compare committed model-facing catalogs, recorded tool sets and native method schemas. */
import { z } from 'zod'
import { distinct, field, keys, object, own, record, strings, type Dict } from './json.ts'
import { changedLines, type Repository } from './git.ts'
import { resolveScenarios } from './scenarios.ts'
import type { Patch, Ref, Report, SchemaField, Side, SourcePair, ToolDelta } from './types.ts'

type Definition = {
  name: string
  schema: unknown
  line: number
  artifact: ToolDelta['artifact']
  details?: Dict
}
const tool = z.looseObject({ name: z.string(), parameters: z.unknown() })
const snapshot = z.strictObject({ initial: z.array(tool), changes: z.array(z.array(tool)) })
const labels = new Map([['description', 'Description'], ['required', 'Presence']])
const category = 'docs/tool-catalog.md'

function definitions(path: string, text: string): Definition[] {
  if (!text) return []
  if (path === category) {
    const list: Definition[] = []
    const section = /^### \x60([^\x60\n]+)\x60[^\n]*\n([\s\S]*?)(?=^## |^### |(?![\s\S]))/gm
    for (const m of text.matchAll(section)) {
      const fence = /^\x60{3}json\s*\n([\s\S]*?)^\x60{3}/m.exec(m[2] ?? '')
      if (!m[1] || !fence?.[1]) throw new Error(`Missing catalog schema for ${m[1]}`)
      list.push({
        name: m[1],
        schema: JSON.parse(fence[1]),
        artifact: 'Tool catalog',
        line: text.slice(0, m.index).split('\n').length,
      })
    }
    if (!list.length || list.length !== [...text.matchAll(/^\x60{3}json\s*$/gm)].length)
      throw new Error('Catalog headings and JSON blocks do not agree')
    return list
  }
  const json: unknown = JSON.parse(text)
  if (path.endsWith('tool-schemas.expected.json')) {
    const data = snapshot.parse(json)
    let from = 0
    return [data.initial, ...data.changes].flatMap((arr, step) =>
      arr.map((item) => {
        const { name, parameters, ...details } = item
        if (parameters === undefined) throw new Error(`No parameter schema for ${name}`)
        const idx = text.indexOf('"name": ' + JSON.stringify(name), from)
        if (idx >= 0) from = idx + 1
        return {
          name: step ? `${name} · update ${step}` : name,
          schema: parameters,
          details,
          line: idx >= 0 ? text.slice(0, idx).split('\n').length : 1,
          artifact: step ? ('Recorded update' as const) : ('Recorded tools' as const),
        }
      }),
    )
  }
  const { oneOf, ...envelope } = object(json)
  if (!Array.isArray(oneOf)) throw new Error('Native protocol has no oneOf operation list')
  const operations: Definition[] = oneOf.map((value: unknown) => {
    const name = discriminator(value)
    if (!name) throw new Error('Unrecognized native operation tag')
    const line = text.split('\n').findIndex(s => s.includes('"const": ' + JSON.stringify(name.value))) + 1
    return { name: name.value, schema: value, artifact: 'Native protocol', line: line || 1 }
  })
  operations.push({ name: 'Protocol metadata', schema: envelope, line: 1, artifact: 'Native protocol' })
  return operations
}

function discriminator(value: unknown) {
  if (!record(value) || !record(value.properties)) return
  for (const k of ['method', 'kind', 'type', 'op', 'action', 'name']) {
    const item = own(value.properties, k)
    if (record(item) && typeof item.const === 'string') return { tag: k, value: item.const }
  }
}
function choices(items: unknown[]) {
  const map = new Map<string, unknown>()
  for (const item of items) {
    const tag = discriminator(item)
    if (!tag) return
    const key = tag.tag + '=' + tag.value
    if (map.has(key)) return
    map.set(key, item)
  }
  return Object.fromEntries(map)
}
function shape(s: Dict, required?: boolean) {
  let kind = s.type
  if (kind === undefined) {
    if (s.oneOf) kind = 'oneOf'
    else if (s.anyOf) kind = 'anyOf'
    else if (s.properties) kind = 'object'
    else kind = s.$ref ?? 'schema'
  }
  const name = typeof kind === 'string' ? kind : JSON.stringify(kind)
  if (required === undefined) return name
  return (required ? 'required · ' : 'optional · ') + name
}
function compareSchema(
  a: unknown,
  b: unknown,
  path: string,
  out: SchemaField[],
  oldRequired?: boolean,
  newRequired?: boolean,
) {
  if (!distinct(a, b) && oldRequired === newRequired) return
  if ((a !== undefined && !record(a)) || (b !== undefined && !record(b))) {
    out.push(field(path, 'Schema', a, b))
    return
  }
  const left = object(a ?? {}),
    right = object(b ?? {})
  const oldProps = object(left.properties ?? {}),
    newProps = object(right.properties ?? {})
  const oldList = strings(left.required ?? []),
    newList = strings(right.required ?? [])
  const propertyNames = keys(oldProps, newProps)
  const structure =
    oldRequired !== newRequired || distinct(left.type, right.type) || a === undefined || b === undefined
  if (structure) {
    let label = 'Type'
    if (a === undefined) label = 'Added'
    else if (b === undefined) label = 'Removed'
    else if (oldRequired !== newRequired) label = 'Presence'
    out.push(
      field(
        path,
        label,
        a === undefined ? undefined : shape(left, oldRequired),
        b === undefined ? undefined : shape(right, newRequired),
      ),
    )
  }
  for (const key of propertyNames) {
    const old = own(oldProps, key),
      next = own(newProps, key)
    compareSchema(
      old,
      next,
      path + '.' + key,
      out,
      old === undefined ? undefined : oldList.includes(key),
      next === undefined ? undefined : newList.includes(key),
    )
  }
  for (const key of keys(left, right)) {
    if (key === 'type' || key === 'properties') continue
    const old = own(left, key),
      next = own(right, key)
    if (!distinct(old, next)) continue
    if (key === 'required' && [...oldList, ...newList].every(k => propertyNames.includes(k))) continue
    if (key === 'items' && (record(old) || old === undefined) && (record(next) || next === undefined)) {
      compareSchema(old, next, path + '[]', out)
      continue
    }
    if (['oneOf', 'anyOf'].includes(key) && Array.isArray(old ?? []) && Array.isArray(next ?? [])) {
      const prev = choices(Array.isArray(old) ? old : []),
        after = choices(Array.isArray(next) ? next : [])
      if (prev && after) {
        for (const tag of keys(prev, after))
          compareSchema(own(prev, tag), own(after, tag), path + '[' + tag + ']', out)
        continue
      }
    }
    out.push(
      field(
        path + '.' + key,
        labels.get(key) ?? 'Constraint',
        old,
        next,
      ),
    )
  }
}

/**
 * Compare schema constraints independently of property presence.
 * @param before - Original value.
 * @param after - Revised value.
 * @returns Field-level changes.
 */
export function schemaFields(before: unknown, after: unknown) {
  const out: SchemaField[] = []
  compareSchema(before, after, 'input', out)
  if (!out.length && distinct(before, after)) out.push(field('input', 'Representation', before, after))
  return out
}

function pairDefinitions(prev: Definition[], next: Definition[]) {
  const result: ({ left: Definition; right?: Definition | undefined } | { left?: never; right: Definition })[] = []
  const remaining = new Set(next)
  const unmatched: Definition[] = []
  for (const left of prev) {
    const right = next.find(
      r =>
        remaining.has(r) &&
        r.name === left.name &&
        !distinct(left.schema, r.schema) &&
        !distinct(left.details, r.details),
    )
    if (right) {
      remaining.delete(right)
      result.push({ left, right })
    } else unmatched.push(left)
  }
  for (const left of unmatched) {
    const right = next.find(r => remaining.has(r) && r.name === left.name)
    if (right) remaining.delete(right)
    result.push({ left, right })
  }
  for (const right of remaining) result.push({ right })
  return result
}

function location(f: Patch, file: number, side: Side, line: number): Ref {
  const candidates = f.hunks.flatMap(h => [...changedLines(h)]).filter(row => row.side === side)
  return {
    file,
    side,
    line: candidates.find(row => row.line >= line)?.line ?? candidates.at(-1)?.line ?? 0,
  }
}
/**
 * Compare tool definitions, recorded updates and native operations.
 * @param report - Report receiving the comparison.
 * @param pair - Original and revised Git blobs.
 * @param oldIndex - Original path-to-blob index.
 * @param newIndex - Revised path-to-blob index.
 * @param repo - Repository containing both revisions.
 */
export function analyzeTools(
  report: Report,
  pair: SourcePair,
  oldIndex: Map<string, string>,
  newIndex: Map<string, string>,
  repo: Repository,
) {
  const { items, replaced } = resolveScenarios(repo, report, pair, oldIndex, newIndex)
  const artifacts = report.files.flatMap((f, file) => {
    if (
      replaced.has(file) ||
      ![f.path, f.oldPath].some(
        p =>
          p === category || p.endsWith('/tool-schemas.expected.json') || p.endsWith('/protocol.schema.json'),
      )
    )
      return []
    return [{ file, before: f.oldPath, after: f.path }]
  })
  for (const { file, before, after } of [...artifacts, ...items]) {
    const f = report.files[file]
    if (!f) throw new Error('Missing patch for tool schema')
    const shared = f.path !== after || f.oldPath !== before
    try {
      const prev = definitions(before, pair.base.get(before) ?? ''),
        next = definitions(after, pair.head.get(after) ?? '')
      const hash = newIndex.get(after)
      const copies =
        !shared && f.status === 'A' && hash
          ? [...oldIndex]
            .filter(([k, v]) => v === hash && k.endsWith('/tool-schemas.expected.json'))
            .map(([k]) => k)
          : []
      const count = (items: Definition[]) =>
        items.filter(x => x.artifact !== 'Native protocol' || x.name !== 'Protocol metadata').length
      const changes: ToolDelta[] = []
      let identical = 0
      for (const { left, right } of pairDefinitions(prev, next)) {
        const item = right ?? left
        if (!item) throw new Error('Missing tool definition')
        const fields = schemaFields(left?.schema, right?.schema)
        const a = left?.details ?? {},
          b = right?.details ?? {}
        for (const k of keys(a, b)) {
          if (distinct(own(a, k), own(b, k)))
            fields.push(field('tool.' + k, 'Metadata', own(a, k), own(b, k)))
        }
        if (!fields.length) {
          identical += count([item])
          continue
        }
        let kind: ToolDelta['kind'] = 'changed'
        if (copies.length) kind = 'same-content'
        else if (!left) kind = 'added'
        else if (!right) kind = 'removed'
        changes.push({
          name: item.name,
          artifact: item.artifact,
          source: location(f, file, right ? 'head' : 'base', shared ? 1 : item.line),
          kind,
          fields,
        })
      }
      report.tools.push({
        file,
        references: shared ? { base: before, head: after } : undefined,
        before: count(prev),
        after: count(next),
        identical,
        copies,
        changes,
      })
    } catch (err) {
      report.notices.push({
        scope: 'Tool schemas',
        file,
        message: err instanceof Error ? err.message : 'Unrecognized tool schema',
      })
    }
  }
}
