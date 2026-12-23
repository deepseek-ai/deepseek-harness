/** Repository inputs shared by file grouping, blob selection and schema analysis. */
import type { Role } from './types.ts'

/**
 * Locale modules can export types and participate in the same edits as other source files.
 * @param role - Display group for a changed file.
 * @returns Whether to include the patch in source analysis.
 */
export function sourceRole(role: Role): boolean {
  return role === 'code' || role === 'locale'
}

export const toolCatalog = 'docs/tool-catalog.md'
export const toolSet = 'tool-schemas.expected.json'
export const scenario = /^snapshots\/([^/]+)\/([^/]+)\/snapshot\.yml$/
export const inventory = 'docs/persistence-schema.json'
export const decision = /^docs\/persistence-changes\/.+\.md$/
export const sourceFile = /\.[cm]?[jt]sx?$/
export const svgFile = /\.svg$/i
export const manifest = /(^|\/)package\.json$/

/**
 * Identify recorded or generated inputs that carry tool definitions.
 * @param path - Git path in the revision.
 * @returns Whether to load the blob for the schema reader.
 */
export function toolArtifact(path: string) {
  return path === toolCatalog || path.endsWith('/' + toolSet) || path.endsWith('/protocol.schema.json')
}
