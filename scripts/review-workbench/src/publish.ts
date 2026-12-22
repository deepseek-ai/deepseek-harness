/** Publish one pinned report through the GitHub PR Artifacts API and verify the returned version. */
import { gh } from './process.ts'
import { z } from 'zod'
import { objectId as sha, validateSlug } from './github.ts'
import type { Selection } from './types.ts'

const name = 'review-workbench'
const kind = 'embedded_html'
const number = z.int().positive()
const revision = z.object({ sha })
const current = z.object({
  number,
  head: revision,
  base: revision.extend({ ref: z.string() }),
  state: z.enum(['open', 'closed']),
  changed_files: z.int().nonnegative(),
  additions: z.int().nonnegative(),
  deletions: z.int().nonnegative(),
})
const stored = z.object({
  number,
  name: z.literal(name),
  type: z.literal(kind),
  commit_oid: sha,
  body: z.string(),
})
type Request = (
  method: 'GET' | 'PUT',
  path: string,
  input?: { type: string; body: string; commit_oid: string },
) => unknown

const api: Request = (method, path, input) => {
  const args = [
    'api',
    '--hostname',
    'github.com',
    '--method',
    method,
    '-H',
    'Accept: application/vnd.github+json',
    '-H',
    'X-GitHub-Api-Version: 2026-03-10',
    path,
  ]
  if (input) args.push('--input', '-')
  // Pass the complete document on stdin to keep its contents out of shell arguments.
  return gh(args, input)
}

/**
 * Write one PR artifact and verify the exact version before returning.
 * @param selection - One GitHub PR. The CLI also accepts a historical PR.
 * @param html - Self-contained report to upload.
 * @param mergeBase - Merge base used to generate this report.
 * @param request - Synchronous transport, defaulting to the authenticated gh CLI.
 * @throws For stacks, local comparisons, changed diffs and unconfirmed writes or read-backs.
 * @returns Verified artifact URL.
 */
export function publish(selection: Selection, html: string, mergeBase: string, request: Request = api) {
  const { initial, layers } = selection
  const pull = layers[0]
  if (
    selection.stack !== undefined ||
    layers.length !== 1 ||
    !pull ||
    pull.number !== initial ||
    pull.state === 'local'
  ) {
    throw new Error('Publishing requires a single GitHub PR report.')
  }
  const repo = validateSlug(selection.repository)
  const path = `repos/${repo}/pulls/${number.parse(initial)}`
  const head = sha.parse(pull.headRefOid)
  const base = pull.baseRefOid
  const branch = pull.baseRefName
  const open = pull.state === 'open'
  const expected = pull
  const comparison = sha.parse(mergeBase)
  function assertCurrent() {
    const live = current.parse(request('GET', path))
    if (open && live.state !== 'open') throw new Error('The PR closed during publication.')
    if (live.number !== initial || live.head.sha !== head || live.base.ref !== branch ||
      live.changed_files !== expected.changedFiles || live.additions !== expected.additions ||
      live.deletions !== expected.deletions)
      throw new Error('The PR head, target or diff totals changed. Regenerate the report.')
    if (live.base.sha !== base) {
      const diff = request('GET', `repos/${repo}/compare/${live.base.sha}...${head}?per_page=1`)
      if (z.object({ merge_base_commit: revision }).parse(diff).merge_base_commit.sha !== comparison)
        throw new Error('The merge base changed. Regenerate the report.')
    }
  }
  assertCurrent()
  let id: number
  try {
    const created = request('PUT', path + '/artifacts/' + name, { type: kind, commit_oid: head, body: html })
    id = z.object({ number }).parse(created).number
  } catch (error) {
    throw new Error(
      `Artifact write was not confirmed. Check the PR’s Artifacts tab before retrying. ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    )
  }
  const url = `https://github.com/${repo}/pull/${initial}/artifacts/${id}`
  try {
    const result = z.object({ artifact: stored }).parse(request('GET', `${path}/artifacts/${id}`))
    const artifact = result.artifact
    if (artifact.number !== id || artifact.commit_oid !== head || artifact.body !== html)
      throw new Error('Artifact number, commit or HTML did not match the generated report.')
    assertCurrent()
  } catch (error) {
    throw new Error(
      `The artifact was written at ${url}, but verification failed. ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    )
  }
  return url
}
