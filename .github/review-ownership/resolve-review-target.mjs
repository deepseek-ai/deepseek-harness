#!/usr/bin/env node

import { appendFileSync, readFileSync } from 'node:fs'
import process from 'node:process'
import { pathToFileURL } from 'node:url'

import {
  createGitHubApi,
  isRecord,
  resolveApprovalPull,
} from './check-approval.mjs'
import { resolveApprovalEvent } from './publish-approval.mjs'

/**
 * Resolve the current PR for review coverage and head-diff. Ready shared PRs require
 * a GraphQL lookup and reject when the Operator cannot be verified.
 * @param {{event: unknown, readApi: ReturnType<typeof createGitHubApi>}} options Event payload and read API.
 * @returns {Promise<{number: number, headSha: string, baseBranch: string, author: string, draft: boolean} | null>} Target, or null when the event has no open current pull request.
 */
export async function reviewTargetFromEvent({ event, readApi }) {
  const resolved = await resolveApprovalEvent({ event, readApi })
  if (resolved === null) return null
  const pull = await resolveApprovalPull(resolved, readApi)
  const base = isRecord(resolved) && isRecord(resolved.pull_request) && isRecord(resolved.pull_request.base)
    ? resolved.pull_request.base
    : undefined
  if (!isRecord(base) || typeof base.ref !== 'string' || !/^[^\s]+$/u.test(base.ref)) {
    throw new Error('pull request has no valid base branch')
  }
  return {
    number: pull.number,
    headSha: pull.headSha,
    baseBranch: base.ref,
    author: pull.author,
    draft: pull.draft,
  }
}

/**
 * Format the review target as step outputs. A ready shared PR supplies its Operator as pr_author.
 * @param {Awaited<ReturnType<typeof reviewTargetFromEvent>>} target Review target, or null when skipped.
 * @returns {Record<string, string>} Step outputs.
 */
export function reviewTargetOutput(target) {
  if (target === null) return { found: 'false' }
  return {
    found: 'true',
    pull_number: String(target.number),
    head_sha: target.headSha,
    base_branch: target.baseBranch,
    pr_author: target.author,
    draft: target.draft ? 'true' : 'false',
  }
}

async function main() {
  const eventPath = process.env.GITHUB_EVENT_PATH
  if (!eventPath) throw new Error('GITHUB_EVENT_PATH is not set')
  const readToken = process.env.READ_TOKEN
  if (!readToken) throw new Error('READ_TOKEN is not set')
  const outputPath = process.env.GITHUB_OUTPUT
  if (!outputPath) throw new Error('GITHUB_OUTPUT is not set')
  const event = JSON.parse(readFileSync(eventPath, 'utf8'))
  const readApi = createGitHubApi({ token: readToken, apiUrl: process.env.GITHUB_API_URL })
  const target = await reviewTargetFromEvent({ event, readApi })
  for (const [key, value] of Object.entries(reviewTargetOutput(target))) {
    appendFileSync(outputPath, `${key}=${value}\n`)
  }
  if (target === null) {
    process.stdout.write('Skipped an issue, closed pull request, or superseded pull-request head.\n')
    return
  }
  process.stdout.write(`Resolved pull request #${target.number} at ${target.headSha} into ${target.baseBranch}.\n`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    process.stderr.write(`review target resolution failed: ${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  })
}
