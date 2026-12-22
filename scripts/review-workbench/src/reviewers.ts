/** Project path ownership onto the original file indices of one comparison. */
import { readFileSync } from 'node:fs'
import { z } from 'zod'
import type { Report } from './types.ts'

const owners = z.array(z.tuple([z.string().min(1), z.array(z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/))]))

/**
 * Load exact paths from a workbench reviewer artifact, including explicit empty lists.
 * @param file - Local path to reviewers.json.
 * @returns A lookup that rejects partial maps instead of marking missing files unassigned.
 */
export function readReviewers(file: string) {
  const rows = owners.parse(JSON.parse(readFileSync(file, 'utf8')))
  const byPath = new Map(rows)
  if (byPath.size !== rows.length) throw new Error('Duplicate path in reviewer map.')
  return (path: string) => {
    const reviewers = byPath.get(path)
    if (!reviewers) throw new Error('Reviewer map does not cover every changed path.')
    return reviewers
  }
}

/**
 * Include both sides of a rename and keep overlapping reviewers in patch order.
 * @param report - One PR's patches and author, if known.
 * @param owners - GitHub logins named for a repository-relative path.
 * @returns Nonempty reviewer scopes excluding the PR author, sorted by login.
 */
export function reviewerScopes(
  report: Pick<Report, 'files' | 'pull'>,
  owners: (path: string) => readonly string[],
) {
  const author = report.pull.author?.toLowerCase()
  const scopes = new Map<string, { login: string; files: number[] }>()
  report.files.forEach(({ path, oldPath }, index) => {
    for (const name of new Set([path, oldPath])) {
      for (const login of owners(name)) {
        const key = login.toLowerCase()
        if (key === author) continue
        let scope = scopes.get(key)
        if (!scope) {
          scope = { login, files: [] }
          scopes.set(key, scope)
        }
        if (scope.files.at(-1) !== index) scope.files.push(index)
      }
    }
  })
  return [...scopes.values()].sort((a, b) => a.login.localeCompare(b.login, 'en'))
}
