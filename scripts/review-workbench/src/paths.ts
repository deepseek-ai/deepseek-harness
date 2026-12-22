/** Repository inputs shared by file grouping, blob selection and schema analysis. */
export const toolCatalog = 'docs/tool-catalog.md'
export const toolSet = 'tool-schemas.expected.json'
export const scenario = /^snapshots\/([^/]+)\/([^/]+)\/snapshot\.yml$/
export const inventory = 'docs/persistence-schema.json'
export const decision = /^docs\/persistence-changes\/.+\.md$/
export const sourceFile = /\.[cm]?[jt]sx?$/
export const manifest = /(^|\/)package\.json$/

/**
 * Identify recorded or generated inputs that carry tool definitions.
 * @param path - Git path in the revision.
 * @returns Whether to load the blob for the schema reader.
 */
export function toolArtifact(path: string) {
  return path === toolCatalog || path.endsWith('/' + toolSet) || path.endsWith('/protocol.schema.json')
}
