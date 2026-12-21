/** Decode committed inventories without loading the compiler, history or acknowledgement writers. */
import {
  SCHEMA_NODE_KEY_LENGTH, canonicalizeSchema, renderPersistenceSnapshot,
  schemaChildren, schemaDigest, schemaTableEntry, serializeSchemaNode,
} from './persistence-schema-model.ts'
import type {
  CanonicalSchema, PersistenceRoot, PersistenceSchemaInventory, PersistenceType,
  SchemaNode, SchemaProperty, SchemaTupleElement, SourceCompatibility,
} from './persistence-schema-model.ts'
import { validSourceCompatibility } from './persistence-source-policy.ts'

const DIGEST_PATTERN = /^[a-f0-9]{64}$/u

function record(value: unknown, label: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} must be an object`)
  return value as Record<string, unknown>
}

function keys(value: Record<string, unknown>, expected: readonly string[], label: string, optional: readonly string[] = []): void {
  const missing = expected.find(key => !Object.hasOwn(value, key))
  const unexpected = Object.keys(value).find(key => !expected.includes(key) && !optional.includes(key))
  if (missing !== undefined || unexpected !== undefined) throw new Error(`${label}: ${missing === undefined ? `unknown field ${unexpected}` : `missing field ${missing}`}`)
}

function array(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`${label} must be an array`)
  return value
}

function textValue(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.length === 0) throw new Error(`${label} must be a non-empty string`)
  return value
}

function bool(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') throw new Error(`${label} must be boolean`)
  return value
}

function digest(value: unknown, label: string): string {
  const result = textValue(value, label)
  if (!DIGEST_PATTERN.test(result)) throw new Error(`${label} must be a SHA-256 digest`)
  return result
}

function parseNode(value: unknown, label: string, formatVersion: 1 | 2, ref: (value: unknown) => number): SchemaNode {
  const node = record(value, label)
  switch (node.kind) {
    case 'primitive':
      keys(node, ['kind', 'type'], label)
      if (!['null', 'boolean', 'number', 'string', 'never'].includes(String(node.type))) throw new Error(`${label}: invalid primitive`)
      return { kind: 'primitive', type: node.type as Extract<SchemaNode, { kind: 'primitive' }>['type'] }
    case 'literal':
      keys(node, ['kind', 'value'], label)
      if (!['string', 'boolean', 'number'].includes(typeof node.value)
        || typeof node.value === 'number' && !Number.isFinite(node.value)) throw new Error(`${label}: invalid literal`)
      return { kind: 'literal', value: node.value as string | number | boolean }
    case 'opaque':
      keys(node, ['kind', 'reason'], label)
      if (!['any', 'unknown'].includes(String(node.reason))) throw new Error(`${label}: invalid opaque reason`)
      return { kind: 'opaque', reason: node.reason as 'any' | 'unknown' }
    case 'array':
      keys(node, ['kind', 'element'], label)
      return { kind: 'array', element: ref(node.element) }
    case 'tuple':
      keys(node, ['kind', 'elements'], label)
      return { kind: 'tuple', elements: array(node.elements, label).map((rawElement): SchemaTupleElement => {
        const element = record(rawElement, label)
        keys(element, ['type', 'optional', 'rest'], label)
        return { type: ref(element.type), optional: bool(element.optional, label), rest: bool(element.rest, label) }
      }) }
    case 'object': {
      keys(node, ['kind', 'properties', 'indices'], label)
      const names = new Set<string>()
      const properties = array(node.properties, label).map((rawProperty): SchemaProperty => {
        const property = record(rawProperty, label)
        keys(property, ['name', 'type', 'optional'], label, formatVersion === 2 ? ['compatibility'] : [])
        if (typeof property.name !== 'string') throw new Error(`${label}: property name must be a string`)
        const name = property.name
        if (names.has(name)) throw new Error(`${label}: duplicate property ${name}`)
        names.add(name)
        return { name, type: ref(property.type), optional: bool(property.optional, label),
          ...(property.compatibility === undefined ? {} : { compatibility: parseCompatibility(property.compatibility, label) }) }
      })
      const indices = array(node.indices, label).map((rawIndex) => {
        const entry = record(rawIndex, label)
        keys(entry, ['key', 'value'], label)
        return { key: ref(entry.key), value: ref(entry.value) }
      })
      return { kind: 'object', properties, indices }
    }
    case 'union': {
      keys(node, ['kind', 'types'], label)
      const types = array(node.types, label)
      if (types.length === 0) throw new Error(`${label}: empty union`)
      return { kind: 'union', types: types.map(ref) }
    }
    default:
      throw new Error(`${label}: unknown schema node kind ${String(node.kind)}`)
  }
}

function parseCompatibility(value: unknown, label: string): SourceCompatibility {
  const policy = record(value, `${label} source compatibility`)
  keys(policy, ['version', 'policy', 'binding', 'discriminator', 'unknownKinds', 'attributionKinds'], label)
  if (policy.version !== 1 || policy.policy !== 'session-source-attribution'
    || (policy.binding !== 'session.user-message.source' && policy.binding !== 'session.developer-message.source')
    || policy.discriminator !== 'kind' || policy.unknownKinds !== 'preserve') {
    throw new Error(`${label}: unsupported source compatibility policy`)
  }
  return { version: 1, policy: 'session-source-attribution', binding: policy.binding, discriminator: 'kind', unknownKinds: 'preserve',
    attributionKinds: array(policy.attributionKinds, label).map(kind => textValue(kind, label)) }
}

/** Parse the committed current inventory or an enforced acknowledgement snapshot.
 * @param text - JSON text in the layout written by encodePersistenceSnapshot.
 * @returns the validated inventory with canonical graphs.
 */
export function parsePersistenceSnapshot(text: string): PersistenceSchemaInventory {
  return parseSnapshot(text, 'current').inventory
}

/** Parse a historical inventory with optional surface operations.
 * @param text - JSON text captured from a historical source tree.
 * @returns the validated inventory; current acknowledgements use the strict parser.
 */
export function parseHistoricalPersistenceSnapshot(text: string): PersistenceSchemaInventory {
  return parseSnapshot(text, 'historical').inventory
}

/**
 * Read the canonical inventory and its validated, content-addressed node table.
 * @param text - Committed JSON in its canonical layout.
 * @param mode - Historical inventories allow optional surface operations. Review also accepts legacy source line metadata.
 * @returns The inventory and the same nodes keyed by their serialized digest prefixes.
 */
export function parseSnapshot(text: string, mode: 'current' | 'historical' | 'review') {
  const parsed: unknown = JSON.parse(text)
  const input = record(parsed, 'schema inventory')
  keys(input, ['formatVersion', 'roots', 'types', 'nodes'], 'schema inventory')
  const formatVersion = input.formatVersion
  if (formatVersion !== 1 && formatVersion !== 2) throw new Error('unsupported persistence schema normalization version')
  const table = record(input.nodes, 'schema nodes')
  const nodeKeys = Object.keys(table)
  const positions = new Map(nodeKeys.map((key, index) => [key, index]))
  const position = (value: unknown, label: string): number => {
    const found = typeof value === 'string' ? positions.get(value) : undefined
    if (found === undefined) throw new Error(`${label} references an unknown schema node`)
    return found
  }
  const graph = nodeKeys.map(key =>
    parseNode(table[key], `schema node ${key}`, formatVersion, value => position(value, `schema node ${key}`)))
  for (const [index, key] of nodeKeys.entries()) {
    const node = graph[index] as SchemaNode
    if (node.kind === 'object') {
      for (const property of node.properties) {
        if (property.compatibility !== undefined && !validSourceCompatibility(graph, node, property)) {
          throw new Error(`schema node ${key}: invalid source compatibility binding or attribution kinds`)
        }
      }
    }
    const [canonicalKey, canonical] = schemaTableEntry(graph, index)
    if (canonicalKey !== key) throw new Error(`schema node ${key}: key does not match its subgraph digest`)
    if (JSON.stringify(canonical) !== JSON.stringify(table[key])) throw new Error(`schema node ${key}: node is not canonical`)
  }
  const used = new Set<number>()
  const graphOf = (graphDigest: string, label: string): CanonicalSchema => {
    const prefix = graphDigest.slice(0, SCHEMA_NODE_KEY_LENGTH)
    const index = positions.get(prefix)
    if (index === undefined) throw new Error(`${label}: no schema node for digest prefix ${prefix}`)
    const pending = [index]
    while (pending.length > 0) {
      const next = pending.pop() as number
      if (used.has(next)) continue
      used.add(next)
      pending.push(...schemaChildren(graph[next] as SchemaNode))
    }
    const schema = canonicalizeSchema(graph, index)
    if (graphDigest !== schemaDigest(schema)) throw new Error(`${label}: schema digest mismatch`)
    return schema
  }
  const names = new Set<string>()
  const roots = array(input.roots, 'schema roots').map((rawRoot): PersistenceRoot => {
    const root = record(rawRoot, 'schema root')
    keys(root, ['key', 'kind', 'digest'], 'schema root', ['event', 'surface'])
    const key = textValue(root.key, 'root key')
    if (names.has(key)) throw new Error(`duplicate schema root ${key}`)
    names.add(key)
    if (root.kind === 'event') {
      if (key !== `event:${textValue(root.event, 'event name')}`) throw new Error(`invalid event root key ${key}`)
      bool(root.surface, 'event surface membership')
    } else if ((root.kind !== 'header' || !['SessionHeader', 'JsonlHeaderLine'].includes(key))
      && (root.kind !== 'envelope' || key !== 'SessionEventEnvelope')) throw new Error(`invalid schema root ${key}`)
    if (root.kind !== 'event' && (root.event !== undefined || root.surface !== undefined)) throw new Error(`${key}: non-event metadata`)
    const schema = graphOf(digest(root.digest, `${key} digest`), key)
    if (root.kind === 'event') validateEventMetadata(schema, String(root.event), root.surface === true, mode !== 'current')
    return root.kind === 'event'
      ? { key, kind: 'event', event: root.event as string, surface: root.surface as boolean, digest: root.digest as string, schema }
      : { key, kind: root.kind, digest: root.digest as string, schema }
  })
  const types = array(input.types, 'schema types').map((rawType): PersistenceType => {
    const type = record(rawType, 'schema type')
    keys(type, ['digest', 'names', 'sources'], 'schema type')
    const typeDigest = digest(type.digest, 'shared digest')
    const schema = graphOf(typeDigest, `shared schema ${typeDigest}`)
    const typeNames = array(type.names, 'type names').map(name => textValue(name, 'type name'))
    const sources = array(type.sources, 'type sources').map((source) => {
      const location = textValue(source, 'type source')
      if (mode !== 'review' && /:\d+(?::\d+)?$|#L\d+(?:-L\d+)?$/u.test(location)) {
        throw new Error('schema sources must omit line numbers')
      }
      return location
    })
    return { digest: typeDigest, schema, names: typeNames, sources }
  })
  const orphan = nodeKeys.find((_, index) => !used.has(index))
  if (orphan !== undefined) throw new Error(`schema node ${orphan} is not reachable from any root or type`)
  const inventory: PersistenceSchemaInventory = { formatVersion, roots, types }
  const serialized = new Map(nodeKeys.map((key, index) =>
    [key, serializeSchemaNode(graph[index] as SchemaNode, child => nodeKeys[child] as string)]))
  if (renderPersistenceSnapshot(inventory, serialized) !== text) throw new Error('schema inventory is not in canonical layout')
  return { inventory, nodes: serialized }
}

function validateEventMetadata(schema: CanonicalSchema, event: string, surface: boolean, historical: boolean): void {
  const pending = [0]
  const visited = new Set<number>()
  while (pending.length > 0) {
    const index = pending.pop() as number
    if (visited.has(index)) continue
    visited.add(index)
    const node = schema.nodes[index] as SchemaNode
    if (node.kind === 'union') { pending.push(...node.types); continue }
    if (node.kind !== 'object') throw new Error(`${event}: event schema must be an object`)
    const tag = node.properties.find(property => property.name === 'type')
    const value = tag === undefined ? undefined : schema.nodes[tag.type]
    if (tag?.optional !== false || value?.kind !== 'literal' || value.value !== event) throw new Error(`${event}: event schema type does not match its root`)
    const operation = node.properties.find(property => property.name === 'surfaceOp')
    if (surface ? operation === undefined || !historical && operation.optional : operation !== undefined) throw new Error(`${event}: surface metadata does not match its schema`)
  }
}

/** Value readers shared by the inventory and its acknowledgement records. */
export const snapshotReaders = { record, keys, array, textValue, bool, digest }
