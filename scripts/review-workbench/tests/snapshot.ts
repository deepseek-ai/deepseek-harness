/** Construct canonical inventories using the same serializer as the repository. */
import { canonicalizeSchema, encodePersistenceSnapshot, schemaDigest, type SchemaNode } from '../../persistence-schema-model.ts'

/**
 * Build a single header entry for field diff tests.
 * @param nodes - Graph with the header at index zero.
 * @param names - Qualified source names for selected graph nodes.
 * @returns Canonical text and the digest matched by a decision record.
 */
export function snapshot(nodes: SchemaNode[], names: Record<number, string[]> = {}) {
  const schema = canonicalizeSchema(nodes, 0)
  const digest = schemaDigest(schema)
  const text = encodePersistenceSnapshot({
    formatVersion: 2,
    roots: [{ key: 'SessionHeader', kind: 'header', digest, schema }],
    types: Object.entries(names).map(([index, owners]) => {
      const schema = canonicalizeSchema(nodes, Number(index))
      return { digest: schemaDigest(schema), schema, names: owners, sources: [] }
    }),
  })
  return { digest, text }
}

/**
 * Two modes share an error object. Only one mode also changes at the top level.
 * @param added - Include the optional properties on the revised side.
 * @returns A named union with two paths to the same nested edit.
 */
export function retrySnapshot(added: boolean) {
  const extra = added ? [{ name: 'trace', type: 6, optional: true }] : []
  const id = { name: 'id', type: 6, optional: true }
  const failure = { name: 'failure', type: 5, optional: false }
  return snapshot([
    { kind: 'union', types: [1, 2] },
    { kind: 'object', properties: [{ name: 'mode', type: 3, optional: false }, failure, ...(added ? [id, ...extra] : [])], indices: [] },
    { kind: 'object', properties: [{ name: 'mode', type: 4, optional: false }, failure], indices: [] },
    { kind: 'literal', value: 'normal' },
    { kind: 'literal', value: 'always' },
    { kind: 'object', properties: [id, ...extra], indices: [] },
    { kind: 'primitive', type: 'string' },
  ], { 0: ['retry.ts#Retry'], 5: ['retry.ts#Failure'] }).text
}
