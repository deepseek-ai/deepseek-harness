/** Test-only direct Remote face over the Session Controller's internal controllers. */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MemorySessionDataService, prepareStoredSession } from '@deepseek-ai/dsh-agent-loop-testkit'
import { buildSessionHeader, SessionLogOffset, checkSessionLog } from '@deepseek-ai/dsh-session'
import { ArraySessionData } from '@deepseek-ai/dsh-session-data'
import { Context, Service } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ModelSelection as AgentModelSelection } from '@deepseek-ai/dsh-agent'
import type {
  AdmittedPromptContentPart,
  AttachmentAdmissionPart,
  ImageAttachmentLimits,
} from '@deepseek-ai/dsh-attachment'
import type { Session, SessionEvent, SessionHeader, SessionHeaderMeta, SessionId } from '@deepseek-ai/dsh-session'
import type { SessionObservation } from '@deepseek-ai/dsh-session-query'
import type { SessionProjectionsValue } from '../src/types.ts'
import {
  SessionPersistenceNotFoundError,
  type SessionPersistenceRevision,
  SessionReadOnlyError,
  type SessionAccess,
  type SessionHandle,
  type SessionHandleReadOptions,
  type SessionPersistenceListOptions,
  type SessionPersistenceOpenOptions,
  type SessionPersistenceSnapshot,
  type SessionPersistenceStatOptions,
} from '@deepseek-ai/dsh-session-persistence'
import * as JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionQueryEngine from '@deepseek-ai/dsh-session-query'
import { vi } from 'vitest'
import {
  RemoteError,
  remoteErrorOf,
  type RemoteResult,
} from '@deepseek-ai/dsh-typert-protocol'
import RemoteAccessService from '@deepseek-ai/dsh-api-remote-access'
import SessionController from '../src/index.ts'
import type {
  SessionAttachmentRequest,
  SessionAttachmentValue,
  SessionCancelRequest,
  SessionCancelValue,
  SessionControlFrame,
  SessionCreateRequest,
  SessionCreateValue,
  SessionForkRequest,
  SessionForkValue,
  SessionFollowFrame,
  SessionFollowRequest,
  SessionListRequest,
  SessionListValue,
  SessionEventsPage,
  SessionPageRequest,
  SessionPromptRequest,
  SessionPromptValue,
  SessionRenameRequest,
  SessionRenameValue,
  SessionResumeQueueRequest,
  SessionResumeQueueValue,
  SessionSearchRequest,
  SessionSearchFrame,
  SessionSearchStreamRequest,
  SessionSearchValue,
  SessionSelectModelRequest,
  SessionSelectModelValue,
  SessionProjectionsRequest,
  SessionProjectionFrame,
  SessionUpdateQueueRequest,
  SessionUpdateQueueValue,
} from '../src/types.ts'

/** Direct test face for the generated `ctx.remote.session` unary methods these tests exercise. */
export interface TestSessionRemote {
  list(request: SessionListRequest, signal?: AbortSignal): Promise<RemoteResult<SessionListValue>>
  search(request: SessionSearchRequest, signal?: AbortSignal): Promise<RemoteResult<SessionSearchValue>>
  searchStream(request: SessionSearchStreamRequest, signal?: AbortSignal): AsyncIterable<SessionSearchFrame>
  create(request: SessionCreateRequest): Promise<RemoteResult<SessionCreateValue>>
  selectModel(request: SessionSelectModelRequest): Promise<RemoteResult<SessionSelectModelValue>>
  rename(request: SessionRenameRequest): Promise<RemoteResult<SessionRenameValue>>
  fork(request: SessionForkRequest): Promise<RemoteResult<SessionForkValue>>
  prompt(request: SessionPromptRequest, signal?: AbortSignal): Promise<RemoteResult<SessionPromptValue>>
  attachment(request: SessionAttachmentRequest): Promise<RemoteResult<SessionAttachmentValue>>
  updateQueue(request: SessionUpdateQueueRequest): Promise<RemoteResult<SessionUpdateQueueValue>>
  resumeQueue(request: SessionResumeQueueRequest): Promise<RemoteResult<SessionResumeQueueValue>>
  cancel(request: SessionCancelRequest): Promise<RemoteResult<SessionCancelValue>>
  events(request: SessionPageRequest, signal?: AbortSignal): Promise<RemoteResult<SessionEventsPage>>
  projections(request: SessionProjectionsRequest, signal?: AbortSignal): Promise<RemoteResult<SessionProjectionsValue>>
  follow(request: SessionFollowRequest, signal?: AbortSignal): AsyncIterable<SessionFollowFrame>
  observeProjections(request: SessionProjectionsRequest, signal?: AbortSignal): AsyncIterable<SessionProjectionFrame>
  control(signal?: AbortSignal): AsyncIterable<SessionControlFrame>
}

/** Dependencies and policy supplied by a Session Controller unit harness. */
export interface TestSessionRemoteDefaults {
  readonly defaultModelSelection: () => AgentModelSelection
  readonly cwd: string
  readonly saveDefaultModelSelection?: (selection: AgentModelSelection) => void | Promise<void>
  readonly listWorkSliceMs?: number
}

const installed = new WeakMap<Context, SessionController>()

/** Image policy for controller fixtures without attachment I/O. */
export const TEST_IMAGE_LIMITS: ImageAttachmentLimits = Object.freeze({
  maxImageBytes: 5 * 1024 * 1024,
  maxImagesPerMessage: 20,
  maxMessageImageBytes: 100 * 1024 * 1024,
  maxImagePixels: 40_000_000,
  maxImageDimension: 2000,
  mediaTypes: Object.freeze(['image/png'] as const),
})

/** Compact header-and-events point read a persistence double declares per session. */
interface TestSessionInspection {
  readonly meta: SessionHeader
  readonly events: readonly SessionEvent[]
}

type LegacyTestPersistence = Record<string, unknown> & {
  readonly list?: (signal?: AbortSignal) => Promise<readonly SessionHeader[]>
  readonly inspect?: (
    sessionId: SessionId,
    signal?: AbortSignal,
  ) => Promise<TestSessionInspection | undefined>
  readonly stat?: (
    sessionId: SessionId,
    options?: SessionPersistenceStatOptions,
  ) => Promise<SessionPersistenceSnapshot | undefined>
  readonly open?: (
    sessionId: SessionId,
    access: SessionAccess,
    options?: SessionPersistenceOpenOptions,
  ) => Promise<SessionHandle>
}

/** One immutable read handle over a double's inspected header and events. */
function testReadHandle(
  sessionId: SessionId,
  inspection: TestSessionInspection,
): SessionHandle {
  const events = Object.freeze([...inspection.events])
  return {
    id: sessionId,
    header: inspection.meta,
    inheritedEventCount: SessionLogOffset(0),
    access: 'read',
    read: (offset = 0, length?: number, options?: SessionHandleReadOptions) => {
      options?.signal?.throwIfAborted()
      return Promise.resolve({
        eventState: 'detached',
        events: structuredClone(events.slice(offset, length === undefined ? undefined : offset + length)),
      } as const)
    },
    append: () => Promise.reject(new SessionReadOnlyError(sessionId, 'append')),
    flush: () => Promise.reject(new SessionReadOnlyError(sessionId, 'flush')),
    close: () => Promise.resolve(),
    [Symbol.asyncDispose]: () => Promise.resolve(),
  }
}

/**
 * Adapt a compact header/inspect persistence double onto the handle-based
 * abstract the production readers consume: `list` snapshots wrap the double's
 * headers, `stat` derives a metadata-less snapshot from the listing, and
 * `open` serves immutable read handles over the double's `inspect` result.
 */
export function testSessionPersistence(
  _ctx: Context,
  persistence: LegacyTestPersistence,
): Record<string, unknown> {
  const listHeaders = async (signal?: AbortSignal): Promise<readonly SessionHeader[]> =>
    await persistence.list?.(signal) ?? []
  const adapted: Record<string, unknown> = {
    ...persistence,
    list: async (options?: SessionPersistenceListOptions) =>
      (await listHeaders(options?.signal)).map(header => ({
        header,
        revision: brandString<SessionPersistenceRevision>(`test:${header.id}:list`),
      })),
  }
  if (persistence.stat === undefined) {
    adapted.stat = async (
      sessionId: SessionId,
      options?: SessionPersistenceStatOptions,
    ): Promise<SessionPersistenceSnapshot | undefined> => {
      options?.signal?.throwIfAborted()
      const header = (await listHeaders(options?.signal)).find(listed => listed.id === sessionId)
      return header === undefined
        ? undefined
        : { header, revision: brandString<SessionPersistenceRevision>(`test:${sessionId}:stat`) }
    }
  }
  if (persistence.open === undefined) {
    adapted.open = async (
      sessionId: SessionId,
      access: SessionAccess,
      options?: SessionPersistenceOpenOptions,
    ): Promise<SessionHandle> => {
      options?.signal?.throwIfAborted()
      if (access !== 'read') {
        throw new Error(`test persistence double only serves read handles (requested "${access}")`)
      }
      const inspection = await persistence.inspect?.(sessionId, options?.signal)
      if (inspection === undefined) throw new SessionPersistenceNotFoundError(sessionId)
      return testReadHandle(sessionId, inspection)
    }
  }
  return adapted
}

/** A context whose Memory `sessionData` service binds the detached data of hand-built Observations. */
const detachedContext = new Context()
new MemorySessionDataService(detachedContext)

/**
 * Detached Session data members for a hand-built Observation over an unseeded header.
 * @param header - header the Observation reports.
 * @returns `data`, whose state reads fold in memory.
 */
export function observationData(header: SessionHeader): Pick<SessionObservation, 'data'> {
  const data = new ArraySessionData(checkSessionLog(header.id, header, undefined, undefined, 'snapshot'), detachedContext.sessionData).readonlyView()
  return { data }
}

/**
 * Create a live Session over data of the mounted `sessionData` service, as the agent loop does.
 * A Session of the synchronous store holds array data without that service and cannot fork.
 * @param ctx - test context with `sessions` and `sessionData`; its fiber owns the Session.
 * @param id - identity of the new Session.
 * @param meta - header fields.
 * @returns the entered and announced Session.
 */
export async function createServiceBackedSession(ctx: Context, id: SessionId, meta?: SessionHeaderMeta): Promise<Session> {
  const session = prepareStoredSession(ctx, await ctx.sessionData.create(buildSessionHeader(id, meta)), { mode: 'create' })
  ctx.effect(function* () {
    yield ctx.sessions.enter(session)
    ctx.sessions.announce(session)
  }, 'test-remote.createServiceBackedSession()')
  return session
}

/**
 * Mount the JSONL persistence backend on a temporary root that the context's disposal removes,
 * so the mounted `sessionData` provider stores every Session it creates and serves stored ones.
 * @param ctx - test context; its fiber owns the backend and the directory.
 * @returns the backend's session root directory.
 */
export async function mountTestPersistence(ctx: Context): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-session-controller-'))
  ctx.effect(() => () => rm(root, { recursive: true, force: true }), 'test-remote.mountTestPersistence()')
  const sessions = join(root, 'sessions')
  await ctx.plugin(JsonlSessionPersistence, { root: sessions, compression: 'none' })
  return sessions
}

/**
 * Store one Session log through the mounted persistence backend and release it, so it is listed,
 * inspected, and opened as a cold record.
 * @param ctx - test context with `sessionPersistence`.
 * @param header - stored header.
 * @param events - stored events in seq order; none for an empty log.
 * @returns the stored header.
 */
export async function storeSession(
  ctx: Context, header: SessionHeader, events: readonly SessionEvent[] = [],
): Promise<SessionHeader> {
  const handle = await ctx.sessionPersistence.create(header, { inheritedEventCount: SessionLogOffset(0) })
  try {
    if (events.length > 0) await handle.append(events)
    await handle.flush()
  } finally {
    await handle.close()
  }
  return header
}

/**
 * Publish the stored log of `id` as a live Session the way a resume does: the mounted `sessionData`
 * provider opens it for write, the Store prepares it in restore mode (appending the resume marker),
 * and the calling fiber enters and announces it.
 * @param ctx - test context with `sessions`, `sessionData`, and a stored log under `id`; its fiber owns the Session.
 * @param id - identity of the stored Session.
 * @returns the entered and announced Session.
 */
export async function attachStoredSession(ctx: Context, id: SessionId): Promise<Session> {
  const data = await ctx.sessionData.open(id, { mode: 'write' })
  const session = prepareStoredSession(ctx, data, { mode: 'restore' })
  await data.flush()
  ctx.effect(function* () {
    yield ctx.sessions.enter(session)
    ctx.sessions.announce(session)
    yield () => data.close()
  }, 'test-remote.attachStoredSession()')
  return session
}

/** Concrete point-read query used by Session Controller tests that do not exercise search. */
class TestSessionQuery extends SessionQueryEngine {
  initialize(): Promise<void> {
    return this[Service.init]()
  }

  override searchSessions(): Promise<never> {
    return Promise.reject(new Error('session search is not configured in this test'))
  }

  override searchEvents(): Promise<never> {
    return Promise.reject(new Error('event search is not configured in this test'))
  }
}

/**
 * Install the required projection, Session data, and point-query services for direct controller tests.
 * @param ctx - test context that receives missing services.
 * @returns when the installed query service has registered its projections.
 */
export async function installSessionReadTestServices(ctx: Context): Promise<void> {
  if (ctx.get('sessionData') === undefined) new PersistedSessionDataService(ctx)
  if (ctx.get('sessionProjections') === undefined) new SessionProjectionRegistry(ctx)
  if (ctx.get('sessionQuery') === undefined) await new TestSessionQuery(ctx).initialize()
}

async function installControllers(
  ctx: Context,
  defaults: TestSessionRemoteDefaults,
): Promise<SessionController> {
  const found = installed.get(ctx)
  if (found !== undefined) return found

  if (ctx.get('typert') === undefined) {
    const dispose = (): void => {}
    ctx.provide('typert', {
      lookups: { configure: () => dispose },
      contexts: { configureHost: () => dispose },
      resources: { register: () => dispose },
    } as never)
  }
  if (ctx.get('agentDefaultModel') === undefined) {
    ctx.provide('agentDefaultModel', {
      currentSelection: defaults.defaultModelSelection,
      saveSelection: async (selection: AgentModelSelection) => {
        await defaults.saveDefaultModelSelection?.(selection)
      },
    } as never)
  }
  if (ctx.get('llm') === undefined) {
    ctx.provide('llm', {
      listModels: async () => {
        const selection = defaults.defaultModelSelection()
        return [{ id: selection.model, name: selection.model }]
      },
      listProviders: () => {
        const selection = defaults.defaultModelSelection()
        return [{ id: selection.provider, name: selection.provider }]
      },
      isModelInCatalog: async (provider: string, model: string) => {
        const selection = defaults.defaultModelSelection()
        return provider === selection.provider && model === selection.model
      },
    } as never)
  }
  if (ctx.get('attachments') === undefined) {
    ctx.provide('attachments', {
      imageLimits: TEST_IMAGE_LIMITS,
      admitPromptContent: async (
        content: readonly AttachmentAdmissionPart[],
      ): Promise<AdmittedPromptContentPart[]> => {
        const admitted: AdmittedPromptContentPart[] = []
        for (const part of content) {
          if (part.type === 'image') throw new Error('test did not configure image persistence')
          admitted.push(part)
        }
        return admitted
      },
    } as never)
  }
  if (ctx.get('fileUploads') === undefined) {
    ctx.provide('fileUploads', {
      registerAgentResolver: () => () => {},
      resolve: () => undefined,
      bindPrompt: () => ({ commit: () => {}, [Symbol.dispose]: () => {} }),
      retirePrompt: () => {},
    } as never)
  }
  await installSessionReadTestServices(ctx)
  if (ctx.get('remoteAccess') === undefined) new RemoteAccessService(ctx)
  const cwd = vi.spyOn(process, 'cwd').mockReturnValue(defaults.cwd)
  class TestController extends SessionController {
    initialize(): Promise<void> {
      return this[Service.init]()
    }
  }
  let controller: TestController
  try {
    controller = new TestController(
      ctx,
      {
        ...defaults.listWorkSliceMs === undefined ? {} : { listWorkSliceMs: defaults.listWorkSliceMs },
      },
    )
    await controller.initialize()
  } finally {
    cwd.mockRestore()
  }
  installed.set(ctx, controller)
  return controller
}

/** Build or return the production Session Controller for a direct unit harness. */
export async function createSessionTestController(
  ctx: Context,
  defaults: TestSessionRemoteDefaults,
): Promise<SessionController> {
  return await installControllers(ctx, defaults)
}

function remoteResult<T>(
  operation: () => T | Promise<T>,
  signal?: AbortSignal,
): Promise<RemoteResult<T>> {
  return Promise.resolve()
    .then(operation)
    .then(value => ({ ok: true as const, value }))
    .catch((error: unknown) => ({
      ok: false as const,
      error: signal?.aborted === true
        ? new RemoteError('gateway/cancelled', 'request was aborted', {})
        : remoteErrorOf(error)
          ?? new RemoteError(
            'gateway/internal',
            error instanceof Error ? error.message : String(error),
            {},
          ),
    }))
}

/** Build the generated Session Remote's unary result semantics without a carrier. */
export async function createSessionTestRemote(
  ctx: Context,
  defaults: TestSessionRemoteDefaults,
): Promise<TestSessionRemote> {
  const direct = await createSessionTestController(ctx, defaults)
  return {
    list: (request, signal = new AbortController().signal) => remoteResult(
      () => direct.list(request, signal),
      signal,
    ),
    search: (request, signal = new AbortController().signal) => remoteResult(
      () => direct.search(request, signal),
      signal,
    ),
    create: request => remoteResult(() => direct.create(request)),
    selectModel: request => remoteResult(() => direct.selectModel(request)),
    rename: request => remoteResult(() => direct.rename(request)),
    fork: request => remoteResult(() => direct.fork(request)),
    prompt: (request, signal = new AbortController().signal) => remoteResult(
      () => direct.prompt(request, signal),
      signal,
    ),
    attachment: request => remoteResult(() => direct.attachment(request)),
    updateQueue: request => remoteResult(() => direct.updateQueue(request)),
    resumeQueue: request => remoteResult(() => direct.resumeQueue(request)),
    cancel: request => remoteResult(() => direct.cancel(request)),
    events: (request, signal = new AbortController().signal) => remoteResult(
      () => direct.events(request, signal),
      signal,
    ),
    projections: (request, signal = new AbortController().signal) => remoteResult(
      () => direct.projections(request, signal),
      signal,
    ),
    follow: (request, signal = new AbortController().signal) => direct.follow(request, signal),
    searchStream: (request, signal = new AbortController().signal) => direct.searchStream(request, signal),
    observeProjections: (request, signal = new AbortController().signal) => direct.observeProjections(request, signal),
    control: (signal = new AbortController().signal) => direct.control(signal),
  }
}
