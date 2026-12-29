/** Serializable evidence passed to the standalone HTML renderer. */
export type Role = 'code' | 'tests' | 'locale' | 'media' | 'docs' | 'config' | 'generated' | 'output'
export type Side = 'base' | 'head'
export interface Hunk {
  oldStart: number
  newStart: number
  context: string
  lines: string[]
}
export interface Patch {
  path: string
  oldPath: string
  status: 'A' | 'M' | 'D' | 'R' | 'T'
  additions: number
  deletions: number
  role: Role
  binary: boolean
  hunks: Hunk[]
  metadata: string[]
  /** Full SVG text by revision. The HTML renderer replaces it with local image IDs. */
  svg?: Partial<Record<Side, string>>
}
export interface Ref {
  file: number
  side: Side
  line: number
}
/** Additions and deletions require at least one present side. */
export type Difference =
  | { before: string; after?: string | undefined }
  | { before?: undefined; after: string }

export type Change = Difference & { name: string; source: Ref }
/**
 * Runs consume all formatted lines in order. Removals read before, additions read after,
 * and shared lines advance both. Marks use half-open UTF-16 offsets in one unescaped line.
 */
export type SignatureRun =
  | { op: 'same' | 'remove' | 'add'; count: number; marks?: never }
  | { op: 'remove' | 'add'; count: 1; marks: [start: number, end: number][] }
export type Declaration = Change & {
  /**
   * Aligns displayed lines and marks changed words in single-line replacements.
   * When absent, the viewer shows each available side in full without alignment or word marks.
   * Source links always use the original Git coordinates.
   */
  signatureRuns?: SignatureRun[] | undefined
  scope: 'entry' | 'augmentation'
  form: 'header' | 'member' | 'binding' | 'statement'
  baseLine?: number | undefined
  headLine?: number | undefined
}
export interface CaseTitle {
  title: string
  source: Ref
}
export interface Replacement {
  before: string
  after: string
  occurrences: { file: number; oldLine: number; newLine: number }[]
}
export type SchemaField = Difference & {
  path: string
  label: string
  kind: 'structure' | 'description' | 'metadata' | 'constraint'
}
export interface ToolDelta {
  name: string
  artifact: 'Tool catalog' | 'Recorded tools' | 'Native protocol' | 'Recorded update'
  kind: 'added' | 'removed' | 'changed' | 'same-content'
  source: Ref
  fields: SchemaField[]
}
export interface ToolComparison {
  file: number
  before: number
  after: number
  identical: number
  copies: string[]
  references?: { base: string; head: string } | undefined
  changes: ToolDelta[]
}
/** A named object, or a tagged member of a named union, shared by one or more roots. */
export interface PersistedObject {
  owner: string
  variant?: string
  context: { name: string; optional: boolean; type: string }[]
}
export type PersistedField = SchemaField & {
  /** Only direct property edits with an unambiguous owner can share a diff. */
  member?: { object: number; name: string; optional: boolean; selector?: string }
}
export interface PersistedRoot {
  name: string
  before?: string | undefined
  after?: string | undefined
  source: Ref
  fields: PersistedField[]
  decision?: { value: string; source: Ref }
}
export interface StorageMatch {
  name: string
  source: Ref
  fields: string[]
}
/** Normalized PR metadata shared by GitHub and local comparisons. */
export interface Pull {
  number: number
  title: string
  author?: string | null
  state: 'open' | 'merged' | 'closed' | 'local'
  isDraft: boolean
  baseRefName: string
  headRefName: string
  baseRefOid: string
  headRefOid: string
  changedFiles?: number
  additions?: number
  deletions?: number
  commitCount?: number
}
export interface Selection {
  repository: string
  stack?: number
  initial: number
  layers: Pull[]
}
export interface Report {
  pull: Pull
  base: string
  files: Patch[]
  /** Advisory file indices per GitHub login. Absent when no reviewer mapping was loaded. */
  reviewers?: { login: string; files: number[] }[]
  repeated: number[][]
  replacements: Replacement[]
  cases: { added: CaseTitle[]; removed: CaseTitle[] }
  declarations: Declaration[]
  generatedEntries: { output: string; input: string; side: Side }[]
  dependencies: (Change & { section: string; package: string })[]
  tools: ToolComparison[]
  toolSources: StorageMatch[]
  persistence: { roots: PersistedRoot[]; objects?: PersistedObject[]; total?: number; artifacts: number[]; storage: StorageMatch[] }
  notices: Notice[]
}
export interface SourcePair {
  base: Map<string, string>
  head: Map<string, string>
}

/** Stable view keys, independent of the labels displayed in the report. */
export interface Notice {
  scope: 'git' | 'sources' | 'encoding' | 'api' | 'tools' | 'persistence' | 'dependencies' | 'titles' | 'replace'
  message: string
  file?: number
}

/** Format understood by the independent publisher on the default branch. */
export const reportVersion = 1

/**
 * Compare the actual per-file totals with GitHub metadata independently of analyzer notices.
 * @param pull - GitHub supplies all counts. Local comparisons have none.
 * @param files - Actual patch statistics.
 * @returns Whether every available GitHub count matches.
 */
export function totalsMatch(pull: Pull, files: readonly Pick<Patch, 'additions' | 'deletions'>[]) {
  return (pull.changedFiles === undefined || pull.changedFiles === files.length) &&
    (pull.additions === undefined || pull.additions === files.reduce((n, f) => n + f.additions, 0)) &&
    (pull.deletions === undefined || pull.deletions === files.reduce((n, f) => n + f.deletions, 0))
}
