/** The writer reads the HTML as data and resolves the target independently of the PR runner. */
import { z } from 'zod'
import { validateSlug } from './github.ts'
import type { Pull, Selection } from './types.ts'

const oid = z.string().regex(/^[0-9a-f]{40}$/)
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
    state: 'OPEN',
    isDraft: raw.draft,
    author: raw.author ? { login: raw.author } : null,
    baseRefName: raw.base.ref,
    headRefName: raw.head.ref,
    baseRefOid: raw.base.sha,
    headRefOid: raw.head.sha,
    changedFiles: raw.changed_files,
    additions: raw.additions,
    deletions: raw.deletions,
    commits: { totalCount: raw.commits },
  } satisfies Pull
  const selection: Selection = { repository: validateSlug(repository), initial: pull.number, layers: [pull] }
  return { selection, pull, base: raw.mergeBase }
}

const payload = z.object({
  repository: z.string(),
  initial: z.int().positive(),
  stack: z.never().optional(),
  reports: z.tuple([z.object({
    pull: z.object({ number: z.int().positive(), baseRefName: z.string(), baseRefOid: oid, headRefOid: oid }),
    base: oid,
    files: z.array(z.object({ additions: count, deletions: count })),
    notices: z.array(z.object({ scope: z.string().min(1), message: z.string() })),
  })]),
})

/**
 * Reject stale or inconsistent diffs before writing. A partial analysis remains useful to reviewers.
 * @param live - Fresh metadata obtained independently by the publisher.
 * @param html - Untrusted, standalone document from the generator.
 * @returns Number of analysis notices that must fail the run after publication.
 */
export function checkReport(live: ReturnType<typeof readTarget>, html: string): number {
  const marker = '<script id="payload" type="application/json">'
  const start = html.indexOf(marker)
  const end = html.indexOf('</script>', start + marker.length)
  if (start < 0 || end < 0 || start !== html.lastIndexOf(marker) || !html.includes('<main class="embedded">'))
    throw new Error('Expected one review workbench payload and a GitHub preview.')
  const data = payload.parse(JSON.parse(html.slice(start + marker.length, end)))
  const [report] = data.reports
  const { pull, selection, base } = live
  if (
    data.repository !== selection.repository || data.initial !== pull.number ||
    report.pull.number !== pull.number || report.pull.baseRefName !== pull.baseRefName ||
    report.pull.headRefOid !== pull.headRefOid || report.pull.baseRefOid !== pull.baseRefOid ||
    report.base !== base
  ) throw new Error('The report does not match the live PR and its revisions. Run the workflow again.')
  if (
    report.files.length !== pull.changedFiles ||
    report.files.reduce((n, f) => n + f.additions, 0) !== pull.additions ||
    report.files.reduce((n, f) => n + f.deletions, 0) !== pull.deletions ||
    report.notices.some(n => n.scope === 'Git')
  ) throw new Error('Diff totals disagree with GitHub. No report was published.')
  if (report.notices.length && !html.slice(0, start).includes('<strong>Incomplete analysis</strong>'))
    throw new Error('The partial report is missing its visible warning.')
  return report.notices.length
}
