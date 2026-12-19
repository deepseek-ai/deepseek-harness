/** Publish one pinned report through the GitHub PR Artifacts API and verify the returned version. */
import { execFileSync } from 'node:child_process'
import { z } from 'zod'
import { validateSlug } from './github.ts'
import type { Selection } from './types.ts'

const name = 'review-workbench'
const kind = 'embedded_html'
const number = z.int().positive()
const sha = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/)
const revision = z.object({ sha })
const current = z.object({
  number,
  head: revision,
  base: revision.extend({ ref: z.string() }),
  state: z.enum(['open', 'closed']),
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
  const answer = execFileSync('gh', args, {
    input: input ? JSON.stringify(input) : undefined,
    encoding: 'utf8',
    maxBuffer: 128 * 1024 * 1024,
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  return JSON.parse(answer)
}

/**
 * Write one PR artifact and verify the exact version before returning.
 * @param selection - Requested PR or ordered stack.
 * @param html - Self-contained report to upload.
 * @param request - Synchronous GitHub transport.
 * @returns Verified artifact URL.
 */
export function publish(selection: Selection, html: string, request: Request = api) {
  const { initial, layers } = selection
  const pull = layers[0]
  if (
    selection.stack !== undefined ||
    layers.length !== 1 ||
    !pull ||
    pull.number !== initial ||
    pull.state === 'LOCAL'
  ) {
    throw new Error('Publishing requires a single GitHub PR report.')
  }
  const repo = validateSlug(selection.repository)
  const path = `repos/${repo}/pulls/${number.parse(initial)}`
  const head = sha.parse(pull.headRefOid)
  const base = pull.baseRefOid
  const branch = pull.baseRefName
  const open = pull.state === 'OPEN'
  function assertCurrent() {
    const live = current.parse(request('GET', path))
    if (open && live.state !== 'open') throw new Error('The PR closed during publication.')
    if (live.number !== initial || live.head.sha !== head || live.base.sha !== base || live.base.ref !== branch)
      throw new Error('The PR head or base changed. Regenerate the report.')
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
