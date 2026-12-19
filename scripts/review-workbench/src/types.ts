/** Serializable evidence passed to the standalone HTML renderer. */
export type Role = 'code' | 'tests' | 'docs' | 'config' | 'generated' | 'output'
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
}
export interface Ref {
  file: number
  side: Side
  line: number
}
export interface Change {
  name: string
  before?: string | undefined
  after?: string | undefined
  source: Ref
}
export interface Declaration extends Change {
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
export interface SchemaField {
  path: string
  before?: string | undefined
  after?: string | undefined
  label: string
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
export interface PersistedRoot {
  name: string
  before?: string | undefined
  after?: string | undefined
  source: Ref
  fields: SchemaField[]
  decision?: { value: string; source: Ref }
}
export interface StorageMatch {
  name: string
  source: Ref
  fields: string[]
}
export interface Pull {
  number: number
  title: string
  author?: { login: string } | null
  state: string
  isDraft: boolean
  baseRefName: string
  headRefName: string
  baseRefOid: string
  headRefOid: string
  changedFiles?: number
  additions?: number
  deletions?: number
  commits?: { totalCount: number }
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
  repeated: number[][]
  replacements: Replacement[]
  cases: { added: CaseTitle[]; removed: CaseTitle[] }
  declarations: Declaration[]
  generatedEntries: { output: string; input: string; side: Side }[]
  dependencies: (Change & { section: string; package: string })[]
  tools: ToolComparison[]
  toolSources: StorageMatch[]
  persistence: { roots: PersistedRoot[]; total?: number; artifacts: number[]; storage: StorageMatch[] }
  notices: { scope: string; message: string; file?: number }[]
}
export interface SourcePair {
  base: Map<string, string>
  head: Map<string, string>
}
