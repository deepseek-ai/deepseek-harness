/** Status reads of the GitLab provider. */

import { changeRequestKey } from '@deepseek-ai/dsh-experimental-forge'
import type {
  ChangeRequestIssue, ChangeRequestKey, ChangeRequestRef, ChangeRequestSnapshot, ForgeFailure, ForgeStatusProvider,
} from '@deepseek-ai/dsh-experimental-forge'
import { z } from 'zod'
import { GitLabClient } from './client.ts'
import type { GitLabLimits } from './limits.ts'
import { pool } from './pool.ts'
import {
  closingIssuesOf, JOB_PAGE, JOBS_QUERY, jobsPageSchema, needsMergeCheck, POLL_JOBS, projectSchema, snapshotOf, statusQuery, statusViewer,
} from './status.ts'
import type { JobNode, StatusParts } from './status.ts'
import { checkedProject, mergeRequestPath } from './urls.ts'

/** Closing issues one snapshot lists, as many as the GitHub provider lists. */
const CLOSING_ISSUES = 25

/** The issues a merge request closes, kept until its update time changes. */
interface ClosingIssues {
  readonly updatedAt: string
  readonly issues: readonly ChangeRequestIssue[]
  readonly truncated: boolean
}

/** Status reads of GitLab merge requests: snapshots and complete checks. */
export class GitLabStatus implements ForgeStatusProvider {
  /** Closing issues by merge request; one entry per merge request this provider polled. */
  private readonly closing = new Map<ChangeRequestKey, ClosingIssues>()

  /**
   * @param client - host check and GitLab access of the provider.
   * @param limits - bounds on retained check bytes, merge requests per query, and concurrent `glab` processes.
   */
  constructor(private readonly client: GitLabClient, private readonly limits: GitLabLimits) {}

  async fetch(
    refs: readonly ChangeRequestRef[], signal: AbortSignal,
  ): Promise<ReadonlyMap<ChangeRequestKey, ChangeRequestSnapshot | ForgeFailure>> {
    const results = new Map<ChangeRequestKey, ChangeRequestSnapshot | ForgeFailure>()
    const chunks: ChangeRequestRef[][] = []
    const byHost = new Map<string, ChangeRequestRef[]>()
    for (const ref of refs) {
      const failure = this.client.hostFailure(ref.repository.host)
      if (failure !== undefined) results.set(changeRequestKey(ref), failure)
      else byHost.set(ref.repository.host, [...byHost.get(ref.repository.host) ?? [], ref])
    }
    for (const group of byHost.values()) {
      const size = this.limits.statusBatchSize
      for (let index = 0; index < group.length; index += size) chunks.push(group.slice(index, index + size))
    }
    await pool(chunks, this.limits.maxConcurrentRequests, async (chunk) => {
      for (const [key, result] of await this.status(chunk, POLL_JOBS, signal)) results.set(key, result)
    })
    return results
  }

  async fetchChecks(ref: ChangeRequestRef, signal: AbortSignal): Promise<ChangeRequestSnapshot | ForgeFailure> {
    const failure = this.client.hostFailure(ref.repository.host)
    if (failure !== undefined) return failure
    // oxlint-disable-next-line typescript/no-non-null-assertion -- status returns one result for each requested ref.
    return (await this.status([ref], JOB_PAGE, signal, true)).get(changeRequestKey(ref))!
  }

  /**
   * Read the status of merge requests on one host with one GraphQL query, halving the batch while GitLab refuses it as
   * too complex, then read each one's closing issues unless its update time is the one they were read at.
   */
  private async status(
    refs: readonly ChangeRequestRef[], jobs: number, signal: AbortSignal, allJobs = false,
  ): Promise<ReadonlyMap<ChangeRequestKey, ChangeRequestSnapshot | ForgeFailure>> {
    const results = new Map<ChangeRequestKey, ChangeRequestSnapshot | ForgeFailure>()
    // oxlint-disable-next-line typescript/no-non-null-assertion -- callers pass at least one ref, all on one host.
    const host = refs[0]!.repository.host
    const variables: Record<string, unknown> = { jobs }
    refs.forEach((ref, index) => { variables[`p${index}`] = checkedProject(ref); variables[`i${index}`] = String(ref.number) })
    const read = await this.client.api.graphql(host, statusQuery(refs.length), variables, signal)
    if (!read.ok) {
      if (read.failure.code === 'too-large' && refs.length > 1) {
        const half = Math.ceil(refs.length / 2)
        for (const part of [refs.slice(0, half), refs.slice(half)]) {
          for (const [key, result] of await this.status(part, jobs, signal, allJobs)) results.set(key, result)
        }
        return results
      }
      for (const ref of refs) results.set(changeRequestKey(ref), read.failure)
      return results
    }
    const data = z.record(z.string(), z.unknown()).parse(read.body)
    const viewer = statusViewer(data)
    for (const [index, ref] of refs.entries()) {
      const key = changeRequestKey(ref)
      const project = projectSchema.safeParse(data[`m${index}`])
      if (!project.success) results.set(key, { code: 'unavailable', message: 'unexpected GitLab response to the status read' })
      else if (project.data === null || project.data.mergeRequest === null) results.set(key, { code: 'not-found', message: `merge request ${ref.number} was not found` })
      else {
        const parts = { ref, fastForwardOnly: project.data.mergeRequestsFfOnlyEnabled, viewer, node: project.data.mergeRequest }
        results.set(key, await this.snapshot(parts, allJobs, signal))
      }
    }
    return results
  }

  /**
   * Complete one merge request's snapshot with the rest of its jobs, when asked for, and its closing issues, asking GitLab
   * to check its conflicts when it has not since a change.
   */
  private async snapshot(
    parts: Pick<StatusParts, 'ref' | 'fastForwardOnly' | 'viewer' | 'node'>, allJobs: boolean, signal: AbortSignal,
  ): Promise<ChangeRequestSnapshot | ForgeFailure> {
    const { ref, node } = parts
    const jobs: JobNode[] = [...node.headPipeline?.jobs?.nodes ?? []]
    let page = node.headPipeline?.jobs?.pageInfo
    let bytes = Buffer.byteLength(JSON.stringify(node))
    while (allJobs && page?.hasNextPage === true) {
      const cursor = page.endCursor
      if (cursor == null) return { code: 'unavailable', message: 'GitLab job pagination did not advance' }
      const variables = { path: checkedProject(ref), iid: String(ref.number), cursor }
      const read = await this.client.api.graphql(ref.repository.host, JOBS_QUERY, variables, signal)
      if (!read.ok) return read.failure
      bytes += Buffer.byteLength(JSON.stringify(read.body))
      if (bytes > this.limits.maxOutputBytes) return { code: 'too-large', message: `the checks of merge request ${ref.number} exceed maxOutputBytes` }
      const parsed = jobsPageSchema.safeParse(read.body)
      const next = parsed.success ? parsed.data.project?.mergeRequest : undefined
      if (next == null || next.headPipeline?.jobs == null) return { code: 'unavailable', message: 'unexpected GitLab response to the job read' }
      if (next.diffRefs?.headSha !== node.diffRefs?.headSha) return { code: 'unavailable', message: 'the merge request head moved while its checks were read' }
      jobs.push(...next.headPipeline.jobs.nodes)
      page = next.headPipeline.jobs.pageInfo
    }
    // A REST read asks GitLab to check the merge request again, whose outcome a later poll reads; the snapshot reports unknown.
    if (needsMergeCheck(node)) await this.client.api.rest(ref.repository.host, mergeRequestPath(ref), signal)
    const closing = await this.closingIssues(ref, node.updatedAt, signal)
    return snapshotOf({
      ...parts, jobs, jobsTruncated: page?.hasNextPage ?? false, closingIssues: closing.issues, closingIssuesTruncated: closing.truncated,
    })
  }

  /**
   * The issues a merge request closes. GitLab derives them from its description and commit messages, and changing
   * either changes its update time, so a list read at the same update time is reused. A failed read keeps the last
   * list, or none, marked truncated.
   */
  private async closingIssues(ref: ChangeRequestRef, updatedAt: string, signal: AbortSignal): Promise<ClosingIssues> {
    const key = changeRequestKey(ref)
    const kept = this.closing.get(key)
    if (kept?.updatedAt === updatedAt) return kept
    const read = await this.client.api.rest(ref.repository.host, `${mergeRequestPath(ref)}/closes_issues?per_page=${CLOSING_ISSUES + 1}`, signal)
    const listed = read.ok ? closingIssuesOf(read.body, CLOSING_ISSUES) : undefined
    if (listed === undefined) return { updatedAt, issues: kept?.issues ?? [], truncated: true }
    const entry = { updatedAt, issues: listed.issues, truncated: listed.truncated }
    this.closing.set(key, entry)
    return entry
  }
}
