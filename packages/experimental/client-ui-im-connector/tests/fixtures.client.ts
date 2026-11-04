/** Shared fixtures of the Client specs: one bot, its snapshot, a fake `imConnector` Remote and provisioning streams. */
import { vi } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { WorkspaceId, WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { DispatchChoiceReaders, ImConnectorRemote } from '../src/client/model.ts'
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

/** Both platforms registered, the bot above, no default dispatcher, a one-second refresh. */
export const snapshot: ImConnectorSnapshot = { platforms: ['lark', 'qq'], bots: [bot], defaultDispatch: false, refreshIntervalMs: 1000 }

/** A provisioning stream handle over fixed frames, or one that waits until it is disposed. */
export function streamOf(frames: readonly ImProvisionFrame[], options: { hold?: boolean; fail?: unknown } = {}) {
  let release: (() => void) | undefined
  const dispose = vi.fn(() => { release?.() })
  async function* items(): AsyncGenerator<ImProvisionFrame> {
    yield* frames
    if (options.fail !== undefined) throw options.fail
    if (options.hold === true) {
      await new Promise<void>((resolve) => { release = resolve })
      throw new Error('cancelled')
    }
  }
  const iterable = items()
  return { [Symbol.asyncIterator]: () => iterable, send: vi.fn(), end: vi.fn(), dispose }
}

/** A fake Remote whose methods succeed; every method is a mock a spec may reprogram. */
export function fakeRemote() {
  const ok = <T>(value: T): Promise<RemoteResult<T>> => Promise.resolve({ ok: true, value })
  const snapshotRead = vi.fn((_signal?: AbortSignal) => ok(snapshot))
  const create = vi.fn((_request: unknown, _signal?: AbortSignal) => ok(bot))
  const update = vi.fn((_id: ImBotId, _patch: unknown, _signal?: AbortSignal) => ok(bot))
  const setSecret = vi.fn((_id: ImBotId, _secret: string, _signal?: AbortSignal) => ok(undefined))
  const remove = vi.fn((_id: ImBotId, _signal?: AbortSignal) => ok(undefined))
  const check = vi.fn((_id: ImBotId, _signal?: AbortSignal): Promise<RemoteResult<ImBotReadinessView>> => ok({ kind: 'ready' }))
  const provision = vi.fn((_request: ImProvisionStart, _signal?: AbortSignal) => streamOf([{ kind: 'created', bot }]))
  const face: ImConnectorRemote = { snapshot: snapshotRead, create, update, setSecret, removeBot: remove, check, provision }
  const presets = vi.fn<DispatchChoiceReaders['presets']>(async () => [{ id: 'im', name: 'IM' }])
  const providers = vi.fn<DispatchChoiceReaders['providers']>(async () => [{ id: 'deepseek', name: 'DeepSeek', models: [{ id: 'v4', name: 'V4' }] }])
  const choices: DispatchChoiceReaders = { presets, providers }
  return { face, choices, presets, providers, snapshot: snapshotRead, create, update, setSecret, remove, check, provision }
}

/** The Workspace snapshot the page reads its working-directory choices from: one known Workspace. */
export function workspaceStore(items: readonly { path: string; title: string }[] = [{ path: '/repo', title: 'Repo' }]) {
  const snapshot: WorkspaceSnapshot = {
    items: items.map((item, index) => ({
      workspaceId: brandString<WorkspaceId>(`ws-${String(index)}`), path: item.path, title: item.title, sessionIds: [],
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    })),
    archivedSessionIds: [], pinnedSessionIds: [], state: 'idle', phase: 'ready', error: null,
  }
  return createSnapshotStore(snapshot)
}
