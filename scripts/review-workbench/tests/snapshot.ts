/** Construct canonical inventories using the same serializer as the repository. */
import { canonicalizeSchema, encodePersistenceSnapshot, schemaDigest, type SchemaNode } from '../../persistence-schema-model.ts'

/**
 * Build a single header entry for field diff tests.
 * @param nodes - Graph with the header at index zero.
 * @returns Canonical text and the digest matched by a decision record.
 */
export function snapshot(nodes: SchemaNode[]) {
  const schema = canonicalizeSchema(nodes, 0)
  const digest = schemaDigest(schema)
  const text = encodePersistenceSnapshot({
    formatVersion: 2,
    roots: [{ key: 'SessionHeader', kind: 'header', digest, schema }],
    types: [],
  })
  return { digest, text }
}
