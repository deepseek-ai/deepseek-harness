/**
 * Shared fixtures of the Client specs: one bot, its snapshot, a fake `imConnector` Remote, provisioning streams and a
 * fake Host behind the bots `watch` stream.
 */
import { vi, type Mock } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { EnvironmentId, WorkspaceId, WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { DispatchChoiceReaders, ImBotsStream, ImBotsStreamOpener, ImConnectorRemote } from '../src/client/model.ts'
import type {
  ImBotId, ImBotReadinessView, ImBotView, ImConnectorSnapshot, ImProvisionFrame, ImProvisionStart,
} from '../src/types.ts'

/** A running Feishu bot that admits one user and has its own dispatcher. */
export const bot: ImBotView = {
  id: brandString<ImBotId>('bot-1'), platform: 'lark', label: 'Team bot', appId: 'cli_1', owner: 'ou_1', enabled: true,
  options: { platform: 'feishu' },
  access: { chats: [], users: ['ou_1'], writable: true, dispatch: { agentPreset: 'im', provider: 'deepseek', model: 'v4', cwd: '/work' } },
  state: { kind: 'running', status: 'online' }, createdAt: 1, updatedAt: 2,
}

/** Both platforms registered and the bot above. */
export const snapshot: ImConnectorSnapshot = { platforms: ['lark', 'qq'], bots: [bot] }

/** A Remote stream handle over fixed frames whose `send`, `end` and `dispose` are mocks. */
export interface FakeStream<T> {
  [Symbol.asyncIterator]: () => AsyncGenerator<T>
  send: Mock<(...args: unknown[]) => void>
  end: Mock<() => void>
  dispose: Mock<() => void>
}

/** A Remote stream handle over fixed frames, or one that waits until it is disposed. */
export function streamOf<T>(frames: readonly T[], options: { hold?: boolean; fail?: unknown } = {}): FakeStream<T> {
  let release: (() => void) | undefined
  const dispose = vi.fn<() => void>(() => { release?.() })
  async function* items(): AsyncGenerator<T> {
    yield* frames
    if (options.fail !== undefined) throw options.fail
    if (options.hold === true) {
      await new Promise<void>((resolve) => { release = resolve })
      throw new Error('cancelled')
    }
  }
  const iterable = items()
  return { [Symbol.asyncIterator]: () => iterable, send: vi.fn<(...args: unknown[]) => void>(), end: vi.fn<() => void>(), dispose }
}

type Ok<T> = Promise<RemoteResult<T>>

/** The fake Remote's face, dispatch choice readers, and each method as a mock. */
export interface FakeRemote {
  face: ImConnectorRemote
  choices: DispatchChoiceReaders
  presets: Mock<DispatchChoiceReaders['presets']>
  providers: Mock<DispatchChoiceReaders['providers']>
  watch: Mock<(signal?: AbortSignal) => FakeStream<ImConnectorSnapshot>>
  create: Mock<(request: unknown, signal?: AbortSignal) => Ok<ImBotView>>
  update: Mock<(id: ImBotId, patch: unknown, signal?: AbortSignal) => Ok<ImBotView>>
  setSecret: Mock<(id: ImBotId, secret: string, signal?: AbortSignal) => Ok<undefined>>
  remove: Mock<(id: ImBotId, signal?: AbortSignal) => Ok<undefined>>
  check: Mock<(id: ImBotId, signal?: AbortSignal) => Ok<ImBotReadinessView>>
  provision: Mock<(request: ImProvisionStart, signal?: AbortSignal) => FakeStream<ImProvisionFrame>>
}

/** A fake Remote whose methods succeed; every method is a mock a spec may reprogram. */
export function fakeRemote(): FakeRemote {
  const ok = <T>(value: T): Promise<RemoteResult<T>> => Promise.resolve({ ok: true, value })
  const watch = vi.fn((_signal?: AbortSignal) => streamOf<ImConnectorSnapshot>([snapshot]))
  const create = vi.fn((_request: unknown, _signal?: AbortSignal) => ok(bot))
  const update = vi.fn((_id: ImBotId, _patch: unknown, _signal?: AbortSignal) => ok(bot))
  const setSecret = vi.fn((_id: ImBotId, _secret: string, _signal?: AbortSignal) => ok(undefined))
  const remove = vi.fn((_id: ImBotId, _signal?: AbortSignal) => ok(undefined))
  const check = vi.fn((_id: ImBotId, _signal?: AbortSignal): Promise<RemoteResult<ImBotReadinessView>> => ok({ kind: 'ready' }))
  const provision = vi.fn((_request: ImProvisionStart, _signal?: AbortSignal) => streamOf<ImProvisionFrame>([{ kind: 'created', bot }]))
  const face: ImConnectorRemote = { watch, create, update, setSecret, removeBot: remove, check, provision }
  const presets = vi.fn<DispatchChoiceReaders['presets']>(async () => [{ id: 'im', name: 'IM' }])
  const providers = vi.fn<DispatchChoiceReaders['providers']>(async () => [{ id: 'deepseek', name: 'DeepSeek', models: [{ id: 'v4', name: 'V4' }] }])
  const choices: DispatchChoiceReaders = { presets, providers }
  return { face, choices, presets, providers, watch, create, update, setSecret, remove, check, provision }
}

/** One stream the fake Host opened. */
export interface FakeHostStream {
  push(value: ImConnectorSnapshot): void
  end(error: unknown): void
  carrierFailed: () => void
  closed: boolean
}

/**
 * A fake Host behind the bots stream, standing in for `ctx.remote.$stream`: each opened stream delivers the Host's
 * current snapshot, then every pushed one, until the spec loses its connection, ends it, or the model closes it.
 * @param initial - the Host's first snapshot.
 */
export function fakeHost(initial: ImConnectorSnapshot = snapshot) {
  let value = initial
  /** How the next opened stream starts: delivering, or failing for good before its first snapshot. */
  let next: 'deliver' | 'fail' = 'deliver'
  const streams: FakeHostStream[] = []
  const opener = vi.fn<ImBotsStreamOpener>((_open, carrierFailed) => {
    const queue: ImConnectorSnapshot[] = next === 'deliver' ? [value] : []
    let failure: unknown = next === 'fail' ? new Error('stream refused') : undefined
    next = 'deliver'
    let wake: (() => void) | undefined
    const live: FakeHostStream = {
      push(item) { queue.push(item); wake?.() },
      end(error) { failure = error; wake?.() },
      carrierFailed, closed: false,
    }
    streams.push(live)
    const stream: ImBotsStream = {
      async* [Symbol.asyncIterator]() {
        for (;;) {
          const item = queue.shift()
          if (item !== undefined) { yield { value: item, accept: () => {} }; continue }
          if (failure !== undefined) throw failure
          if (live.closed) return
          await new Promise<void>((resolve) => { wake = resolve })
        }
      },
      dispose: vi.fn(async () => { live.closed = true; wake?.() }),
    }
    return stream
  })
  return {
    opener,
    /** Every stream opened so far, oldest first. */
    streams,
    /** Change the Host's snapshot and deliver it to the open streams. */
    publish(snapshot: ImConnectorSnapshot) {
      value = snapshot
      for (const live of streams) if (!live.closed) live.push(snapshot)
    },
    /** Make the next opened stream fail before its first snapshot. */
    refuseNext() { next = 'fail' },
    /** Report a lost connection on the latest stream, which keeps reconnecting. */
    lose() { streams.at(-1)?.carrierFailed() },
    /** End the latest stream for good. */
    end(error: unknown = new Error('ended')) { streams.at(-1)?.end(error) },
  }
}

/** The Workspace snapshot the page reads its working-directory choices from: one known Workspace. */
export function workspaceStore(items: readonly { path: string; title: string }[] = [{ path: '/repo', title: 'Repo' }]) {
  const snapshot: WorkspaceSnapshot = {
    items: items.map((item, index) => ({
      workspaceId: brandString<WorkspaceId>(`ws-${String(index)}`), defaultEnvironmentId: brandString<EnvironmentId>(`env-${String(index)}`), path: item.path, title: item.title, sessionIds: [],
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    })),
    archivedSessionIds: [], pinnedSessionIds: [],
    deletingSessionIds: [], capabilities: { sessionDelete: false }, state: 'idle', phase: 'ready', error: null,
  }
  return createSnapshotStore(snapshot)
}
