/** The writer reads the HTML as data and resolves the target independently of the PR runner. */
import { z } from 'zod'
import { objectId as oid, validateSlug } from './github.ts'
import { totalsMatch, reportVersion, type Pull, type Selection } from './types.ts'

const revision = z.object({ ref: z.string().min(1), sha: oid })
const count = z.int().nonnegative()
const target = z.object({
  number: z.int().positive(),
  title: z.string(),
  state: z.literal('open'),
  draft: z.boolean(),
  author: z.string().nullable(),
  base: revision,
  head: revision,
  mergeBase: oid,
  changed_files: count,
  additions: count,
  deletions: count,
  commits: count,
})

/**
 * Read the pinned PR and comparison returned by the GitHub API.
 * @param repository - Repository of the dispatch event.
 * @param input - JSON produced by target.sh in this job.
 * @returns A single open PR and its GitHub merge base.
 */
export function readTarget(repository: string, input: string) {
  const raw = target.parse(JSON.parse(input))
  const pull = {
    number: raw.number,
    title: raw.title,
    state: raw.state,
    isDraft: raw.draft,
    author: raw.author,
    baseRefName: raw.base.ref,
    headRefName: raw.head.ref,
    baseRefOid: raw.base.sha,
    headRefOid: raw.head.sha,
    changedFiles: raw.changed_files,
    additions: raw.additions,
    deletions: raw.deletions,
    commitCount: raw.commits,
  } satisfies Pull
  const selection: Selection = { repository: validateSlug(repository), initial: pull.number, layers: [pull] }
  return { selection, pull, base: raw.mergeBase }
}

const change = z.union([
  z.object({ before: z.string(), after: z.string().optional() }),
  z.object({ after: z.string(), before: z.undefined().optional() }),
])
const fields = z.object({ fields: z.array(change) })
const payload = z.object({
  formatVersion: z.literal(reportVersion),
  repository: z.string(),
  initial: z.int().positive(),
  stack: z.never().optional(),
  reports: z.tuple([z.object({
    pull: z.object({ number: z.int().positive(), baseRefName: z.string(), baseRefOid: oid, headRefOid: oid }),
    base: oid,
    files: z.array(z.object({ additions: count, deletions: count })),
    declarations: z.array(change),
    dependencies: z.array(change),
    tools: z.array(z.object({ changes: z.array(fields) })),
    persistence: z.object({ roots: z.array(fields) }),
    notices: z.array(z.object({ scope: z.string().min(1), message: z.string() })),
  })]),
})

/**
 * Reject stale or inconsistent diffs before writing. A partial analysis remains useful to reviewers.
 * @param live - Fresh metadata obtained independently by the publisher.
 * @param html - Untrusted, standalone document from the generator.
 * @returns Number of analysis notices that must fail the run after publication.
 */
export function checkReport(live: { selection: Selection; pull: Pull; base: string }, html: string): number {
  const marker = '<script id="payload" type="application/json">'
  const start = html.indexOf(marker)
  const end = html.indexOf('</script>', start + marker.length)
  if (start < 0 || end < 0 || start !== html.lastIndexOf(marker))
    throw new Error('Expected exactly one review workbench payload.')
  const preview = html.slice(0, start).split('<div id="app">')[1]
  if (!preview?.startsWith('<main data-workbench-preview ') || !preview.trimEnd().endsWith('</main></div>'))
    throw new Error('Missing GitHub preview before the payload.')
  const parsed = payload.safeParse(JSON.parse(html.slice(start + marker.length, end)))
  if (!parsed.success) throw new Error('Unsupported or invalid workbench payload. Check the report format version and records.')
  const data = parsed.data
  const [report] = data.reports
  const { pull, selection, base } = live
  if (
    data.repository !== selection.repository || data.initial !== pull.number ||
    report.pull.number !== pull.number || report.pull.baseRefName !== pull.baseRefName ||
    report.pull.headRefOid !== pull.headRefOid ||
    report.base !== base
  ) throw new Error('The report does not match the live PR and its revisions. Run the workflow again.')
  if (
    !totalsMatch(pull, report.files) ||
    report.notices.some(n => n.scope === 'git')
  ) throw new Error('Diff totals disagree with GitHub. No report was published.')
  if (report.notices.length && !preview.includes('data-analysis-limit'))
    throw new Error('The partial report is missing its visible warning.')
  return report.notices.length
}
