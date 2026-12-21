/** Discover official stack membership through GitHub. Never infer a stack from branch names. */
import { gh } from './process.ts'
import { z } from 'zod'
import type { Pull, Selection } from './types.ts'

/** Complete SHA-1 or SHA-256 object name, shared by all Git and GitHub readers. */
export const objectId = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/)
const layer = z.object({
  number: z.int().positive(),
  title: z.string(),
  state: z.enum(['OPEN', 'CLOSED', 'MERGED']),
  isDraft: z.boolean(),
  author: z.object({ login: z.string() }).nullable(),
  baseRefName: z.string(),
  headRefName: z.string(),
  baseRefOid: objectId,
  headRefOid: objectId,
  commits: z.object({ totalCount: z.int() }),
  changedFiles: z.int(),
  additions: z.int(),
  deletions: z.int(),
})
function githubPull(raw: z.infer<typeof layer>): Pull {
  const { state, author, commits, ...pull } = raw
  const states = { OPEN: 'open', CLOSED: 'closed', MERGED: 'merged' } as const
  return { ...pull, state: states[state], author: author?.login ?? null, commitCount: commits.totalCount }
}

const membership = z.object({ number: z.int(), size: z.int() })
const entry = z.object({ position: z.int(), pullRequest: layer })
const page = z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() })
const fields =
  'number title state isDraft author { login } baseRefName headRefName baseRefOid headRefOid commits {totalCount} changedFiles additions deletions'
type Query = (query: string, variables: Record<string, number | string>) => unknown

function queryGitHub(query: string, variables: Record<string, number | string>): unknown {
  const args = ['api', '--hostname', 'github.com', 'graphql', '-f', 'query=' + query]
  for (const [name, value] of Object.entries(variables))
    args.push(typeof value === 'number' ? '-F' : '-f', name + '=' + String(value))
  const answer = gh(args)
  return z.object({ data: z.object({ repository: z.object({}).loose() }) }).parse(answer).data
    .repository
}

/**
 * Validate a GitHub repository identifier before constructing API paths.
 * @param value - GitHub owner and repository.
 * @returns The validated owner and repository.
 */
export function validateSlug(value: string) {
  if (!/^[\w-]+\/[\w.-]+$/.test(value) || value.split('/').some(part => part === '.' || part === '..'))
    throw new Error('Expected a GitHub slug in OWNER/REPO form')
  return value
}

/**
 * Resolve PRs in GitHub stack order and reject incomplete membership.
 * @param repository - GitHub owner and repository.
 * @param number - PR or stack number.
 * @param mode - Selection mode.
 * @param query - GraphQL transport. Defaults to authenticated gh API requests.
 * @returns Pinned PR metadata and initial layer.
 */
export function selectGitHub(
  repository: string,
  number: number,
  mode: 'pr' | 'single' | 'stack',
  query: Query = queryGitHub,
): Selection {
  const [owner = '', name = ''] = validateSlug(repository).split('/')
  const ask = (params: string, body: string, vars: Record<string, number | string>) =>
    query(
      'query($owner:String!,$name:String!,' + params + '){repository(owner:$owner,name:$name){' + body + '}}',
      { owner, name, ...vars },
    )
  let member = number
  // GitHub exposes a stack through a member PR. A stack number is not a PR number.
  if (mode === 'stack') {
    let cursor: string | null = null
    for (;;) {
      const result: unknown = ask(
        '$cursor:String',
        'pullRequests(first:100,after:$cursor,orderBy:{field:CREATED_AT,direction:DESC}){nodes{number stack{number}} pageInfo{hasNextPage endCursor}}',
        cursor ? { cursor } : {},
      )
      const { nodes, pageInfo } = z
        .object({
          pullRequests: z.object({
            nodes: z.array(z.object({ number: z.int(), stack: z.object({ number: z.int() }).nullable() })),
            pageInfo: page,
          }),
        })
        .parse(result).pullRequests
      const match = nodes.find(p => p.stack?.number === number)
      if (match) {
        member = match.number
        break
      }
      if (!pageInfo.hasNextPage)
        throw new Error(`No visible member of stack #${number} in ${repository}`)
      if (!pageInfo.endCursor || pageInfo.endCursor === cursor) throw new Error('Stack lookup pagination stalled.')
      cursor = pageInfo.endCursor
    }
  }
  if (mode === 'single') {
    const result = ask('$member:Int!', 'pullRequest(number:$member){' + fields + '}', { member })
    const pull = z.object({ pullRequest: layer }).parse(result).pullRequest
    return { repository, initial: member, layers: [githubPull(pull)] }
  }
  let cursor: string | null = null
  const entries: z.infer<typeof entry>[] = []
  let expected: z.infer<typeof membership> | undefined
  const shape = z.object({
    pullRequest: layer.extend({
      stack: membership.extend({ entries: z.object({ nodes: z.array(entry), pageInfo: page }) }).nullable(),
    }),
  })
  for (;;) {
    const res: unknown = ask(
      '$member:Int!,$cursor:String',
      `pullRequest(number:$member){${fields} stack{number size entries(first:100,after:$cursor){nodes{position pullRequest{${fields}}} pageInfo{hasNextPage endCursor}}}}`,
      cursor ? { member, cursor } : { member },
    )
    const pull = shape.parse(res).pullRequest
    const stack = pull.stack
    if (!stack) {
      if (expected || mode === 'stack')
        throw new Error('Stack membership changed during lookup. Retry the request.')
      return { repository, initial: member, layers: [githubPull(layer.parse(pull))] }
    }
    if (
      (mode === 'stack' && stack.number !== number) ||
      (expected && (expected.size !== stack.size || expected.number !== stack.number))
    )
      throw new Error('Stack changed during lookup. Retry the request.')
    expected = membership.parse(stack)
    entries.push(...stack.entries.nodes)
    const info = stack.entries.pageInfo
    if (!info.hasNextPage) break
    if (!info.endCursor || info.endCursor === cursor) throw new Error('Stack pagination stalled.')
    cursor = info.endCursor
  }
  entries.sort((a, b) => a.position - b.position)
  const layers = entries.map(e => githubPull(e.pullRequest))
  const first = layers[0]
  if (
    !first || layers.length !== expected.size ||
    new Set(layers.map(p => p.number)).size !== layers.length ||
    !layers.some(p => p.number === member) ||
    entries.some((e, i) => e.position !== i + 1)
  )
    throw new Error('Incomplete or inconsistent GitHub stack. Retry or use --single.')
  return { repository, initial: mode === 'stack' ? first.number : member, stack: expected.number, layers }
}
