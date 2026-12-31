import { Context } from '@deepseek-ai/cordis'
import type { Fiber } from '@deepseek-ai/cordis'
import ForgeService, { changeRequestKey } from '../src/index.ts'
import type { Config, ForgeError } from '../src/index.ts'
import type {
  ChangeRequestBrief, ChangeRequestKey, ChangeRequestRef, ChangeRequestSnapshot, ForgeActionFailure, ForgeActionProvider,
  ForgeBriefsProvider, ForgeCodeProvider, ForgeDiscussionProvider, ForgeFailure, ForgeProvider, ForgeReadiness, ForgeRepository,
  ForgeReviewProvider, ForgeStatusProvider, ForgeViewerProvider,
} from '../src/types.ts'

type FetchResult = ReadonlyMap<ChangeRequestKey, ChangeRequestSnapshot | ForgeFailure>
type BriefResult = ReadonlyMap<ChangeRequestKey, ChangeRequestBrief | ForgeFailure>

/** Repository served by the default fake provider. */
export const demo: ForgeRepository = { forge: 'fake', host: 'fake.test', owner: 'Octo', name: 'Demo' }

/** Build a change request reference in `demo` or another repository. */
export function ref(number: number, repository: ForgeRepository = demo): ChangeRequestRef {
  return { repository, number }
}

/** Build an open, mergeable snapshot whose checks passed. */
export function snapshot(target: ChangeRequestRef, overrides: Partial<ChangeRequestSnapshot> = {}): ChangeRequestSnapshot {
  return {
    ref: target,
    url: `https://${target.repository.host}/${target.repository.owner}/${target.repository.name}/change/${target.number}`,
    title: `Change ${target.number}`,
    state: 'open',
    draft: false,
    author: 'octo',
    headBranch: 'topic',
    headSha: 'a'.repeat(40),
    baseBranch: 'main',
    additions: 12,
    deletions: 3,
    mergeability: 'mergeable',
    mergeReady: true,
    mergeMethods: ['squash', 'merge', 'rebase'],
    branchUpdates: [],
    reviewDecision: 'none',
    reviewers: [],
    reviewersTruncated: false,
    canRequestReviews: false,
    checks: [],
    checksRollup: 'success',
    checksTruncated: false,
    canRerunChecks: false,
    unresolvedThreads: 0,
    threadsTruncated: false,
    closingIssues: [],
    closingIssuesTruncated: false,
    updatedAt: '2026-10-09T00:00:00Z',
    closedAt: null,
    ...overrides,
  }
}

/** A group of a provider whose members a test may add or replace. */
export type Writable<T> = { -readonly [K in keyof T]: T[K] }

/** A scripted provider that records every call. Its optional groups are absent until a test sets them. */
export class FakeProvider implements ForgeProvider {
  readonly forge: string
  readonly hosts: readonly string[]
  readonly label = 'Fake'
  readonly changeRequestNoun = 'pull-request'
  readonly fetches: (readonly ChangeRequestRef[])[] = []
  readonly signals: AbortSignal[] = []
  readonly results = new Map<ChangeRequestKey, ChangeRequestSnapshot | ForgeFailure>()
  readonly heads = new Map<string, readonly ChangeRequestRef[]>()
  fetchImpl: ((refs: readonly ChangeRequestRef[], signal: AbortSignal) => Promise<FetchResult>) | undefined
  readinessResult: ForgeReadiness = { state: 'ready', message: null, signIn: null }
  /** Every action in call order, such as `ready 7` or `merge 7 squash <sha>`. */
  readonly calls: string[] = []
  actionResult: ForgeActionFailure | undefined
  /** Patch or file text the reads return. */
  readResult: string | ForgeFailure = ''

  readonly status: Writable<ForgeStatusProvider> = {
    fetch: async (refs, signal) => {
      this.fetches.push(refs)
      this.signals.push(signal)
      if (this.fetchImpl !== undefined) return await this.fetchImpl(refs, signal)
      return new Map(refs.map((target) => {
        const key = changeRequestKey(target)
        return [key, this.results.get(key) ?? { code: 'not-found', message: 'missing' }] as const
      }))
    },
  }

  readonly actions: Writable<ForgeActionProvider> = {
    markReady: async (target) => {
      this.calls.push(`ready ${target.number}`)
      return this.actionResult
    },
    merge: async (target, request) => {
      this.calls.push(`merge ${target.number} ${request.method} ${request.headSha}`)
      return this.actionResult
    },
  }

  readonly code: Writable<ForgeCodeProvider> = {
    diff: async (target, headSha) => {
      this.calls.push(`diff ${target.number} ${headSha}`)
      return this.readResult
    },
    fileText: async (target, commit, path) => {
      this.calls.push(`text ${target.number} ${commit} ${path}`)
      return this.readResult
    },
    fileUrl: (target, commit, path) =>
      `https://${target.repository.host}/${target.repository.owner}/${target.repository.name}/file/${commit}/${path}`,
  }

  review?: Writable<ForgeReviewProvider>
  discussion?: Writable<ForgeDiscussionProvider>
  viewer?: ForgeViewerProvider

  constructor(forge = 'fake', hosts: readonly string[] = [`${forge}.test`]) {
    this.forge = forge
    this.hosts = hosts
  }

  repositoryFromRemote(url: string): ForgeRepository | undefined {
    const match = /^fake:\/\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(url)
    if (match === null) return undefined
    const [, host = '', owner = '', name = ''] = match
    return this.serves(host) ? { forge: this.forge, host, owner, name } : undefined
  }

  changeRequestFromUrl(url: string): ChangeRequestRef | undefined {
    const match = /^https:\/\/([^/]+)\/([^/]+)\/([^/]+)\/change\/(\d+)$/.exec(url)
    if (match === null) return undefined
    const [, host = '', owner = '', name = '', number = '0'] = match
    return this.serves(host) ? { repository: { forge: this.forge, host, owner, name }, number: Number(number) } : undefined
  }

  /** Whether `host` is one of `hosts`, compared without case. */
  private serves(host: string): boolean {
    return this.hosts.some(served => served.toLowerCase() === host.toLowerCase())
  }

  changeRequestUrl(target: ChangeRequestRef): string {
    return `https://${target.repository.host}/${target.repository.owner}/${target.repository.name}/change/${target.number}`
  }

  async findByHead(repository: ForgeRepository, branch: string): Promise<readonly ChangeRequestRef[] | ForgeFailure> {
    return this.heads.get(`${repository.owner}/${repository.name}:${branch}`) ?? []
  }

  async readiness(_host: string, _signal: AbortSignal): Promise<ForgeReadiness> {
    return this.readinessResult
  }
}

/** The brief a snapshot holds, without its other fields. */
export function brief(value: ChangeRequestSnapshot): ChangeRequestBrief {
  const { ref: target, url, title, state, draft, mergeability, reviewDecision, checksRollup } = value
  return { ref: target, url, title, state, draft, mergeability, reviewDecision, checksRollup }
}

/** A {@link FakeProvider} that also reads briefs: those of `results`, unless `briefImpl` answers. */
export class BriefProvider extends FakeProvider {
  readonly briefFetches: (readonly ChangeRequestRef[])[] = []
  briefImpl: ((refs: readonly ChangeRequestRef[], signal: AbortSignal) => Promise<BriefResult>) | undefined
  /** The brief reads this provider declares; a test sets `briefBatchSize` on it. */
  readonly briefs: Writable<ForgeBriefsProvider> = {
    fetchBriefs: async (refs, signal) => {
      this.briefFetches.push(refs)
      if (this.briefImpl !== undefined) return await this.briefImpl(refs, signal)
      return new Map(refs.map((target) => {
        const key = changeRequestKey(target)
        const result = this.results.get(key) ?? { code: 'not-found', message: 'missing' }
        return [key, 'code' in result ? result : brief(result)] as const
      }))
    },
  }

  constructor(...args: ConstructorParameters<typeof FakeProvider>) {
    super(...args)
    this.status.briefs = this.briefs
  }
}

/** Boot a context with only the forge service. */
export async function forgeContext(config: Config = {}): Promise<Context> {
  const ctx = new Context()
  await ctx.use(ForgeService, config)
  return ctx
}

/** Register `provider` from its own plugin fiber, returning that fiber once active. */
export async function provide(ctx: Context, provider: ForgeProvider): Promise<{ fiber: Fiber }> {
  const fiber = ctx.use({
    inject: ['forge'],
    apply(child: Context) {
      child.forge.register(provider)
    },
  })
  await fiber
  return { fiber }
}

/**
 * The fields of the `ForgeError` the registry throws for a forge family without a provider.
 * @param forge - forge family the call named.
 * @returns the fields for `expect.objectContaining`.
 */
export function noProvider(forge: string): Pick<ForgeError, 'name' | 'code' | 'message'> {
  return { name: 'ForgeError', code: 'FORGE_PROVIDER_UNAVAILABLE', message: `forge: no provider is registered for "${forge}"` }
}
