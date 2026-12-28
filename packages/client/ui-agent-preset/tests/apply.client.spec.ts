/**
 * Registration: the General row, the settings section, the new-session chip,
 * the composer chip, and the header label all come from one apply, and each defers until the slot
 * it fills has been declared. A pushed settings change refreshes the surfaces
 * that are already showing, so a default set from one converges the other.
 */

import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import { resolveSlotLabel } from '@deepseek-ai/dsh-client-ui-slots/client'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { createSnapshotStore, type ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import { RemoteError, StaticUiResponsive, TestRemote } from '@deepseek-ai/dsh-client-test-runtime'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { apply as settingsApply, inject as settingsInject } from '@deepseek-ai/dsh-client-ui-settings/client'
import { apply, inject } from '@deepseek-ai/dsh-client-ui-agent-preset/client'
import { AgentPresetComposerSeat } from '../src/client/AgentPresetComposerSeat.tsx'
import type { AgentPresetComposerSeatInjected } from '../src/client/AgentPresetComposerSeat.tsx'
import { AgentPresetLabel } from '../src/client/AgentPresetLabel.tsx'
import type { AgentPresetLabelInjected } from '../src/client/AgentPresetLabel.tsx'
import { AgentPresetSection } from '../src/client/AgentPresetSection.tsx'
import type { AgentPresetSectionInjected } from '../src/client/AgentPresetSection.tsx'
import { AgentPresetSeat } from '../src/client/AgentPresetSeat.tsx'
import type { AgentPresetSeatInjected } from '../src/client/AgentPresetSeat.tsx'
import { AgentPresetSeatController } from '../src/client/seat-store.ts'
import { CreatePluginMenuItem, type CreatePluginMenuItemInjected } from '../src/client/CreatePluginMenuItem.tsx'
import { AgentPresetSectionController } from '../src/client/section-store.ts'
import { apply as hostApply } from '../src/index.ts'
import type { AgentPresetRow } from '@deepseek-ai/dsh-agent-preset-registry/types'
import { brandString } from '@deepseek-ai/dsh-brand'

// These specs assert the shipped Chinese copy. The lane has no jsdom `window`,
// so browser-language detection never runs and a fresh LocaleRuntime opens on
// FALLBACK_LOCALE (en); each bench stages zh explicitly on the locale instead.

/** The Developer tools half of `ctx.configForms`, which filters preset choices. */
function developerTools(enabled = true): { configForms: { developerTools: { enabled: ObservableSnapshot<boolean> } } } {
  return { configForms: { developerTools: { enabled: createSnapshotStore(enabled) } } }
}

const ROSTER_ONE = {
  ok: true as const,
  value: {
    presets: [{ id: 'standard', isDefault: true }],
  },
}

/** The roster after this browser copied one preset of its own. */
const ROSTER_AUTHORED = {
  ok: true as const,
  value: {
    presets: [
      { id: 'standard', isDefault: true },
      { id: 'mine', isDefault: false },
    ],
  },
}

/** The same roster with a second preset carrying the default. */
const ROSTER_MOVED = {
  ok: true as const,
  value: {
    presets: [
      { id: 'standard', isDefault: false },
      { id: 'minimal', isDefault: true },
    ],
  },
}

async function bench(options: {
  failSettingsUpdate?: boolean
  selectGate?: Promise<void>
  /** The Host refuses every selection. */
  selectRefused?: boolean
  /** The preset the Host reports after a selection, when it differs from the request. */
  selectResult?: string
  /** The preset the Host reports a Session's Agent is composed under. */
  composed?: string
  settingsRosterGate?: Promise<undefined>
  describeGate?: Promise<undefined>
  presets?: AgentPresetRow[]
  developerToolsEnabled?: boolean
  labelRefused?: boolean
} = {}) {
  const ctx = new Context()
  // The host's answer, mutable so a spec can move the default the way the
  // settings surface does and watch who re-reads it.
  let ROSTER: { ok: true; value: { presets: AgentPresetRow[] } } = options.presets === undefined
    ? ROSTER_ONE : { ok: true, value: { presets: options.presets } }
  const moveDefault = (): void => { ROSTER = ROSTER_MOVED }
  await ctx.plugin(SlotRegistry).await()
  await ctx.plugin(StaticUiResponsive).await()
  const locale = new LocaleRuntime(ctx)
  locale.setLocale('zh')
  ctx.provide('locale', locale)
  const calls: string[] = []
  let savedDefault = ROSTER.value.presets.find(row => row.isDefault)?.id ?? 'standard'
  let presetRevision = 0
  let developerToolsEnabled = options.developerToolsEnabled ?? true
  let settingsSaved = false
  const settingsRosterStarted = Promise.withResolvers<undefined>()
  // The row reads `describe` to learn whether this browser may write at all,
  // and its default write is the one op this spec records.
  const settings = {
    describe: () => Promise.resolve(options.describeGate).then(() => ({
      ok: true as const,
      value: {
        writable: true,
        hasDocument: true,
        // The accepted Developer tools preference shared by both preset surfaces.
        namespaces: [{
          ns: 'ui-settings',
          schema: { type: 'object', dict: { enabled: { type: 'boolean' } } },
          value: { enabled: developerToolsEnabled },
          autoGenerate: false,
          applies: 'live',
          secrets: [],
          revision: 0,
        }, {
          ns: 'agent-preset-registry',
          schema: { type: 'object', dict: { selectedDefault: { type: 'string', meta: {} } } },
          value: { selectedDefault: savedDefault },
          autoGenerate: false,
          applies: 'live',
          secrets: [],
          revision: presetRevision,
        }],
      },
    })),
    update: (_ns: string, patch: { selectedDefault?: unknown }) => {
      calls.push(`settings:${JSON.stringify(patch)}`)
      if (options.failSettingsUpdate === true) {
        return Promise.resolve({
          ok: false as const,
          error: new RemoteError('gateway/internal', 'settings write disconnected', {}),
        })
      }
      if (typeof patch.selectedDefault === 'string') {
        savedDefault = patch.selectedDefault
      }
      presetRevision += 1
      ROSTER = options.presets === undefined ? savedDefault === 'minimal' ? ROSTER_MOVED : ROSTER_ONE
        : { ok: true, value: { presets: ROSTER.value.presets.map(row => ({ ...row, isDefault: row.id === savedDefault })) } }
      settingsSaved = true
      return Promise.resolve({ ok: true as const, value: {} })
    },

  }
  const remote = new TestRemote(ctx, { settings })
  // The roster and the switch are the AgentPresets Remote namespace; the
  // shared double carries no generated namespaces, so this spec stages its
  // own. Registered twice on purpose: the nested key satisfies the plugin's
  // `inject`, and the property is what `ctx.remote.agentPresets` reads,
  // because the double is a plain provided object rather than a Service.
  const agentPresets = {
    list: () => {
      calls.push('list')
      if (settingsSaved) {
        settingsRosterStarted.resolve(undefined)
        if (options.settingsRosterGate !== undefined) return options.settingsRosterGate.then(() => ROSTER)
      }
      return Promise.resolve(ROSTER)
    },
    read: (id: string) => Promise.resolve({
      ok: true as const,
      value: { agentPreset: id, content: `# ${id}\n[]\n` },
    }),
    save: (id: string) => {
      calls.push(`save:${id}`)
      // The host's roster now contains it, which is the whole point of the
      // save and what every surface must converge on.
      ROSTER = ROSTER_AUTHORED
      return Promise.resolve({ ok: true as const, value: { saved: true } })
    },
    composed: (agentId: SessionId) => {
      calls.push(`composed:${agentId}`)
      return Promise.resolve({ ok: true as const, value: options.composed ?? null })
    },
    label: (agentId: SessionId) => {
      calls.push(`label:${agentId}`)
      if (options.labelRefused === true) {
        return Promise.resolve({ ok: false as const, error: new RemoteError('gateway/internal', 'label unavailable', {}) })
      }
      return Promise.resolve({ ok: true as const, value: { id: 'ptc', name: 'My workflow' } })
    },
    select: (_agentId: SessionId, agentPreset: string) => {
      calls.push(`select:${agentPreset}`)
      return Promise.resolve(options.selectGate).then(() => options.selectRefused === true
        ? { ok: false as const, error: new RemoteError('gateway/internal', 'selection refused', {}) }
        : { ok: true as const, value: options.selectResult ?? agentPreset })
    },
  }
  ctx.provide('remote:agentPresets', agentPresets as never)
  Object.assign(remote, { agentPresets })
  await ctx.plugin({ inject: [...settingsInject], apply: settingsApply }).await()
  if (options.describeGate === undefined) {
    await vi.waitFor(() => {
      expect(ctx.configForms.developerTools.enabled.getSnapshot()).toBe(developerToolsEnabled)
    })
    await vi.waitFor(() => { expect(ctx.configForms.get('ui-settings').getSnapshot().status).toBe('ready') })
  }
  /** Publish a new Developer tools choice the way the settings mirror does. */
  const setDeveloperTools = async (enabled: boolean): Promise<void> => {
    developerToolsEnabled = enabled
    remote.emit('settings/document-updated', ['ui-settings', 1])
    await vi.waitFor(() => { expect(ctx.configForms.developerTools.enabled.getSnapshot()).toBe(enabled) })
  }
  return {
    ctx, slots: ctx.get('slots') as SlotRegistry, calls, moveDefault, remote,
    settingsRosterStarted: settingsRosterStarted.promise, setDeveloperTools,
  }
}

function declareRoot(slots: SlotRegistry): () => void {
  return slots.register({
    name: 'root',
    children: {
      'settings.general.item': { kind: 'list', scope: 'root' },
      'settings.section': { kind: 'list', scope: 'root' },
      conversation: { kind: 'single', scope: 'root' },
    },
  } as never, () => null)
}

/** The conversation's own declarations, which the chip and label wait for. */
function declareConversation(slots: SlotRegistry): () => void {
  return slots.register({
    name: 'conversation',
    children: {
      'conversation.hero.agentPreset': { kind: 'single', scope: 'session-maybe' },
      'conversation.input.left': { kind: 'list', scope: 'session' },
      'conversation.session.header.actions': { kind: 'list', scope: 'session' },
    },
  } as never, () => null)
}

/** The header label's injected face from the declared slot registry. */
function headerLabelInjected(slots: SlotRegistry): AgentPresetLabelInjected {
  return (slots.entries('conversation.session.header.actions')[0]!
    .inject as unknown as () => AgentPresetLabelInjected)()
}

/** Whether one slot entry's injected values are the preset chip's face. */
function isSeatFace(face: Record<string, unknown>): face is Record<string, unknown> & AgentPresetSeatInjected {
  return typeof face['load'] === 'function' && typeof face['select'] === 'function'
    && typeof face['hooks'] === 'object' && face['hooks'] !== null && 'agentPresetSeat' in face['hooks']
}

/** Whether one slot entry's injected values are the composer chip's face, which adds the notice's dismissal. */
function isComposerSeatFace(
  face: Record<string, unknown>,
): face is Record<string, unknown> & AgentPresetComposerSeatInjected {
  return isSeatFace(face) && typeof face['dismissComposerNotice'] === 'function'
    && typeof face['yieldComposerNotice'] === 'function'
    && 'composerNoticeDismissed' in face.hooks && 'composerNoticeYielded' in face.hooks
}

/** A Workspace UI double recording new-session starts. */
function uiWorkspaceDouble() {
  const starts: { workspaceId: unknown; options: unknown }[] = []
  return {
    starts,
    startSession: (workspaceId?: unknown, options?: unknown) => { starts.push({ workspaceId, options }) },
  }
}

/** A sessions double whose list can be moved and whose changes are pushed. */
function sessionsDouble(ctx: Context, state: {
  current?: string
  byId: Record<string, {
    id: string
    blank: boolean
    projectionValues?: { agentPreset?: string | null; agentPresetSelectable?: boolean }
  }>
}) {
  const listeners = new Set<() => void>()
  const bindings = new Map<string, { sessionId: SessionId; ctx: Context }>()
  const snapshot = () => ({
    ...state,
    byId: Object.fromEntries(Object.entries(state.byId).map(([id, row]) => [
      id,
      {
        ...row,
        retainedBy: state.current === id ? { mainView: 1 } : {},
      },
    ])),
  })
  return {
    list: {
      getSnapshot: snapshot,
      subscribe: (fn: () => void) => {
        listeners.add(fn)
        return () => listeners.delete(fn)
      },
    },
    binding: (id: string) => {
      if (state.byId[id] === undefined) return undefined
      let binding = bindings.get(id)
      if (binding === undefined) {
        binding = { sessionId: brandString<SessionId>(id), ctx }
        bindings.set(id, binding)
      }
      return binding
    },
    retainInfo: (id: string) => ({
      getSnapshot: () => {
        const retainedBy = snapshot().byId[id]?.retainedBy ?? {}
        return {
          referenceCount: Object.values(retainedBy).reduce((sum, count) => sum + count, 0),
          retainedBy,
        }
      },
      subscribe: (fn: () => void) => {
        listeners.add(fn)
        return () => listeners.delete(fn)
      },
    }),
    /** Push a list change the way the runtime's store does. */
    notify: () => { for (const fn of listeners) fn() },
    listenerCount: () => listeners.size,
  }
}

async function settingsWithoutChip(initialPreset: string, settingsRosterGate?: Promise<undefined>) {
  const b = await bench(settingsRosterGate === undefined ? {} : { settingsRosterGate })
  declareRoot(b.slots)
  const sessions = sessionsDouble(b.ctx, {
    current: 'blank',
    byId: { blank: { id: 'blank', blank: true, projectionValues: { agentPreset: initialPreset } } },
  })
  const bindingOwner = b.ctx.plugin({ apply() {} })
  await bindingOwner.await()
  sessions.binding('blank')!.ctx = bindingOwner.ctx
  b.ctx.provide('sessions', sessions as never)
  const feature = b.ctx.plugin({ inject: [...inject], apply })
  await feature.await()
  const section = (b.slots.entries('settings.section')[0]!
    .inject as unknown as () => AgentPresetSectionInjected)()
  await section.load()
  expect(b.slots.entries('conversation.hero.agentPreset')).toHaveLength(0)
  return { ...b, bindingOwner, feature, section, sessions }
}

describe('ui-agent-preset apply', () => {
  const settingsActions = [
    { action: 'makeDefault', initial: 'standard', selected: 'minimal', run: (section: AgentPresetSectionInjected) => section.makeDefault('minimal') },
  ]

  it.each(settingsActions)('synchronizes $action before the chip mounts', async ({ initial, selected, run }) => {
    const b = await settingsWithoutChip(initial)
    try {
      await run(b.section)
      expect(b.calls.filter(call => call.startsWith('select:'))).toEqual([`select:${selected}`])
      expect(b.sessions.listenerCount()).toBe(1)
    } finally {
      await b.ctx.fiber.dispose()
    }
    expect(b.sessions.listenerCount()).toBe(0)
  })

  it.each(settingsActions.flatMap(action => (['feature', 'binding'] as const).map(owner => ({ ...action, owner }))))(
    'does not finish $action into a disposed $owner before the chip mounts',
    async ({ initial, run, owner }) => {
      const saved = Promise.withResolvers<undefined>()
      const b = await settingsWithoutChip(initial, saved.promise)
      const operation = run(b.section)
      try {
        expect(b.sessions.listenerCount()).toBe(1)
        await b.settingsRosterStarted
        await (owner === 'feature' ? b.feature : b.bindingOwner).dispose()
        expect(b.sessions.listenerCount()).toBe(0)
        saved.resolve(undefined)
        await operation
        expect(b.calls.filter(call => call.startsWith('select:'))).toEqual([])
      } finally {
        saved.resolve(undefined)
        await operation
        await b.ctx.fiber.dispose()
      }
    },
  )

  it('keeps the host Loader entry inert', () => {
    expect(hostApply).not.toThrow()
  })

  it('declares the services it uses', () => {
    expect(inject).toEqual([
      'slots', 'sessions', 'locale', 'remote', 'remote:agentPresets', 'remote:settings', 'configForms', 'uiResponsive',
    ])
  })

  it('registers the settings section and no General row', async () => {
    const { ctx, slots } = await bench()
    ctx.provide('sessions', sessionsDouble(ctx, { byId: {} }) as never)
    declareRoot(slots)

    await ctx.plugin({ inject: [...inject], apply }).await()

    // The default preset is edited in the section, where the roster is
    // visible; a General row would duplicate the same settings field.
    expect(slots.entries('settings.general.item')).toHaveLength(0)
    const section = slots.entries('settings.section')[0]!
    expect(section.component).toBe(AgentPresetSection)
    expect(section.options).toMatchObject({ id: 'agent-presets', order: 20 })
    // The nav label is a locale-following thunk; owners resolve it at read time.
    expect(resolveSlotLabel(section.options.label)).toBe('Agent 预设')
  })

  it('registers into a declaration that arrives after apply', async () => {
    const { ctx, slots } = await bench()
    ctx.provide('sessions', sessionsDouble(ctx, { byId: {} }) as never)
    await ctx.plugin({ inject: [...inject], apply }).await()

    declareRoot(slots)

    await vi.waitFor(() => { expect(slots.entries('settings.section')).toHaveLength(1) })
  })

  it('binds the Add plugin menu item to the roster and Creator flow and removes it with the feature', async () => {
    const { ctx, slots, setDeveloperTools } = await bench()
    try {
      slots.register({
        name: 'root',
        children: {
          'settings.section': { kind: 'list', scope: 'root' },
          conversation: { kind: 'single', scope: 'root' },
          'plugins.add.actions': { kind: 'list', scope: 'root' },
        },
      } as never, () => null)
      declareConversation(slots)
      ctx.provide('conversation', {} as never)
      ctx.provide('sessions', sessionsDouble(ctx, { byId: {} }) as never)
      const uiWorkspace = uiWorkspaceDouble()
      ctx.provide('uiWorkspace', uiWorkspace as never)
      const feature = ctx.plugin({ inject: [...inject, 'conversation', 'sessions', 'uiWorkspace'], apply })
      await feature.await()

      const entry = slots.entries('plugins.add.actions')[0]!
      expect(entry.component).toBe(CreatePluginMenuItem)
      const action: Partial<CreatePluginMenuItemInjected> | undefined = entry.inject?.()
      if (action?.load === undefined || action.hooks === undefined || action.startCreatorDraft === undefined) {
        throw new Error('expected the injected Create plugin actions')
      }
      await action.load()
      expect(action.hooks.agentPresets.getSnapshot().options).toEqual([{ id: 'standard' }])

      await setDeveloperTools(false)
      action.startCreatorDraft()
      expect(uiWorkspace.starts).toHaveLength(1)
      expect(ctx.configForms.developerTools.enabled.getSnapshot()).toBe(false)

      await feature.dispose()
      expect(slots.entries('plugins.add.actions')).toHaveLength(0)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('hands the section its own store, live Coding Tools preference, and default write', async () => {
    const { ctx, slots, setDeveloperTools } = await bench()
    ctx.provide('sessions', sessionsDouble(ctx, { byId: {} }) as never)
    declareRoot(slots)
    await ctx.plugin({ inject: [...inject], apply }).await()

    const section = (slots.entries('settings.section')[0]!.inject as unknown as () => AgentPresetSectionInjected)()

    expect(section.hooks.developerTools).toBe(ctx.configForms.developerTools.enabled)
    await setDeveloperTools(false)
    expect(section.hooks.developerTools.getSnapshot()).toBe(false)
    await section.load()
    await section.makeDefault('standard')
    expect(section.hooks.agentPresetSection.getSnapshot().rows)
      .toEqual([{ id: 'standard', isDefault: true }])
    await section.view('standard')
    expect(section.hooks.agentPresetSection.getSnapshot().view)
      .toEqual({ id: 'standard', title: 'standard', content: '# standard\n[]\n' })
    section.closeView()
    expect(section.hooks.agentPresetSection.getSnapshot().view).toBeNull()
  })

  it('refreshes a showing surface when its namespace changes, and ignores others', async () => {
    const { ctx, slots, calls, remote } = await bench()
    ctx.provide('sessions', sessionsDouble(ctx, { byId: {} }) as never)
    declareRoot(slots)
    await ctx.plugin({ inject: [...inject], apply }).await()
    const section = (slots.entries('settings.section')[0]!.inject as unknown as () => AgentPresetSectionInjected)()
    await section.load()
    const before = calls.length

    remote.emit('settings/document-updated', ['agent-preset-registry', 1])
    await vi.waitFor(() => { expect(calls.length).toBe(before + 3) })
    const afterRelevant = calls.length

    remote.emit('settings/document-updated', ['llm-deepseek', 1])
    await Promise.resolve()

    // The directory, section, and unbound seat re-read on their own namespace; an unrelated one moves
    // neither, so this rules out a blanket refresh on every settings write.
    expect(calls.length).toBe(afterRelevant)
  })

  it('re-reads both surfaces when the connection comes back', async () => {
    const { ctx, slots, calls } = await bench()
    declareRoot(slots)
    const conversation = declareConversation(slots)
    ctx.provide('conversation', {} as never)
    ctx.provide('sessions', sessionsDouble(ctx, { byId: {} }) as never)
    ctx.provide('uiWorkspace', uiWorkspaceDouble() as never)
    await ctx.plugin({ inject: [...inject], apply }).await()
    const section = (slots.entries('settings.section')[0]!.inject as unknown as () => AgentPresetSectionInjected)()
    await section.load()
    const before = calls.length

    ctx.emit('connection/reset')

    // A reconnect can land on a host whose roster changed under the browser.
    await vi.waitFor(() => { expect(calls.length).toBe(before + 3) })
    conversation()
  })

  it('leaves the section alone until it has been opened once', async () => {
    const { ctx, slots, calls, remote } = await bench()
    ctx.provide('sessions', sessionsDouble(ctx, { byId: {} }) as never)
    declareRoot(slots)
    await ctx.plugin({ inject: [...inject], apply }).await()
    const before = calls.length

    remote.emit('settings/document-updated', ['agent-preset-registry', 1])
    await vi.waitFor(() => { expect(calls.length).toBeGreaterThan(before) })

    // The directory and unbound seat reload: a section nobody opened has
    // nothing to converge, and reading the roster for it would be wasted.
    expect(calls.length - before).toBe(2)
  })

  it('registers the new-session chip, the composer chip and the header label, and drops them on disposal', async () => {
    const { ctx, slots } = await bench()
    declareRoot(slots)
    const conversation = declareConversation(slots)
    ctx.provide('conversation', {} as never)
    ctx.provide('sessions', sessionsDouble(ctx, { byId: {} }) as never)
    ctx.provide('uiWorkspace', uiWorkspaceDouble() as never)
    const fiber = ctx.plugin({ inject: [...inject, 'conversation', 'sessions', 'uiWorkspace'], apply })
    await fiber.await()

    const chip = slots.entries('conversation.hero.agentPreset')[0]!
    expect(chip.component).toBe(AgentPresetSeat)
    const composerChip = slots.entries('conversation.input.left')[0]!
    expect(composerChip.component).toBe(AgentPresetComposerSeat)
    expect(composerChip.options).toMatchObject({ id: 'agent-preset' })
    const label = slots.entries('conversation.session.header.actions')[0]!
    expect(label.component).toBe(AgentPresetLabel)
    expect(label.options).toMatchObject({ id: 'agent-preset', order: -10 })
    await fiber.dispose()
    expect(slots.entries('conversation.hero.agentPreset')).toHaveLength(0)
    expect(slots.entries('conversation.input.left')).toHaveLength(0)
    expect(slots.entries('conversation.session.header.actions')).toHaveLength(0)
    expect(slots.entries('settings.section')).toHaveLength(0)
    conversation()
  })

  it('moves the chip when the default changes on the settings surface', async () => {
    const { ctx, slots, moveDefault, remote } = await bench()
    declareRoot(slots)
    const conversation = declareConversation(slots)
    ctx.provide('conversation', {} as never)
    ctx.provide('sessions', sessionsDouble(ctx, { byId: {} }) as never)
    ctx.provide('uiWorkspace', uiWorkspaceDouble() as never)
    await ctx.plugin({ inject: [...inject, 'conversation', 'sessions', 'uiWorkspace'], apply }).await()

    const chip = slots.entries('conversation.hero.agentPreset')[0]!
    const seat = (chip.inject as unknown as () => AgentPresetSeatInjected)()
    await seat.load()
    expect(seat.hooks.agentPresetSeat.getSnapshot().current).toBe('standard')

    // The chip opens on the deployment default, and the setting it comes from
    // lives on another screen: without this the next session — the very one
    // the setting governs — would be composed from the previous default until
    // a reload.
    // An unrelated namespace moves nothing: the chip re-reads on its own
    // setting, not on every settings write in the process.
    moveDefault()
    remote.emit('settings/document-updated', ['llm-deepseek', 1])
    await Promise.resolve()
    expect(seat.hooks.agentPresetSeat.getSnapshot().current).toBe('standard')

    remote.emit('settings/document-updated', ['agent-preset-registry', 1])
    await vi.waitFor(() => {
      expect(seat.hooks.agentPresetSeat.getSnapshot().current).toBe('minimal')
    })
    conversation()
  })

  it('keys bound seats by Provider generation and refreshes every live seat', async () => {
    const { ctx, slots, calls, remote } = await bench()
    declareRoot(slots)
    declareConversation(slots)
    ctx.provide('conversation', {} as never)
    const state: {
      current?: string
      byId: Record<string, {
        id: string
        blank: boolean
        projectionValues?: { agentPreset?: string | null }
      }>
    } = {
      current: 's1',
      byId: { s1: { id: 's1', blank: true, projectionValues: { agentPreset: 'standard' } } },
    }
    const sessions = sessionsDouble(ctx, state)
    ctx.provide('sessions', sessions as never)
    ctx.provide('uiWorkspace', uiWorkspaceDouble() as never)
    await ctx.plugin({ inject: [...inject, 'conversation', 'sessions', 'uiWorkspace'], apply }).await()
    const injectSeat = slots.entries('conversation.hero.agentPreset')[0]!
      .inject as unknown as (sessionId: SessionId) => AgentPresetSeatInjected
    const first = injectSeat(brandString<SessionId>('s1'))
    const same = injectSeat(brandString<SessionId>('s1'))
    expect(same.hooks.agentPresetSeat).toBe(first.hooks.agentPresetSeat)

    await first.load()
    const beforeRefresh = calls.length
    remote.emit('settings/document-updated', ['agent-preset-registry', 1])
    await vi.waitFor(() => { expect(calls.length).toBeGreaterThan(beforeRefresh + 2) })

    delete state.current
    sessions.notify()
    await first.load()
    state.byId = {}
    sessions.notify()
    await first.load()
    await ctx.fiber.dispose()
  })

  it.each(['feature', 'binding'] as const)('tracks bound preset changes until its %s owner stops', async (disposedOwner) => {
    const selection = Promise.withResolvers<undefined>()
    const { ctx, slots, calls } = await bench({ selectGate: selection.promise })
    try {
      declareRoot(slots)
      declareConversation(slots)
      ctx.provide('conversation', {} as never)
      const state = {
        current: 's1',
        byId: { s1: { id: 's1', blank: true, projectionValues: {} as { agentPreset?: string } } },
      }
      const sessions = sessionsDouble(ctx, state)
      const bindingOwner = ctx.plugin({ apply() {} })
      await bindingOwner.await()
      sessions.binding('s1')!.ctx = bindingOwner.ctx
      ctx.provide('sessions', sessions as never)
      ctx.provide('uiWorkspace', uiWorkspaceDouble() as never)
      const feature = ctx.plugin({ inject: [...inject, 'conversation', 'sessions', 'uiWorkspace'], apply })
      await feature.await()
      const seat = (slots.entries('conversation.hero.agentPreset')[0]!
        .inject as unknown as (sessionId: SessionId) => AgentPresetSeatInjected)(brandString<SessionId>('s1'))
      await seat.load()
      expect(seat.hooks.agentPresetSeat.getSnapshot().current).toBe('')

      state.byId.s1.projectionValues.agentPreset = 'standard'
      sessions.notify()
      expect(seat.hooks.agentPresetSeat.getSnapshot().current).toBe('standard')
      state.byId.s1.projectionValues.agentPreset = 'minimal'
      sessions.notify()
      expect(seat.hooks.agentPresetSeat.getSnapshot().current).toBe('minimal')
      expect(calls.filter(call => call.startsWith('select:'))).toEqual([])

      const selecting = seat.select('standard')
      expect(seat.hooks.agentPresetSeat.getSnapshot().busy).toBe(true)
      sessions.notify()
      sessions.notify()
      expect(calls.filter(call => call.startsWith('select:'))).toEqual(['select:standard'])
      selection.resolve(undefined)
      await selecting
      state.byId.s1.projectionValues.agentPreset = 'standard'
      sessions.notify()

      await (disposedOwner === 'feature' ? feature : bindingOwner).dispose()
      state.byId.s1.projectionValues.agentPreset = 'minimal'
      sessions.notify()
      expect(seat.hooks.agentPresetSeat.getSnapshot().current).toBe('standard')
    } finally {
      selection.resolve(undefined)
      await ctx.fiber.dispose()
    }
  })

  it('does not sync a blank Session that is not retained by the main view', async () => {
    const { ctx, slots, calls } = await bench()
    declareRoot(slots)
    declareConversation(slots)
    ctx.provide('conversation', {} as never)
    const sessions = sessionsDouble(ctx, {
      byId: { s1: { id: 's1', blank: true, projectionValues: { agentPreset: 'standard' } } },
    })
    ctx.provide('sessions', sessions as never)
    ctx.provide('uiWorkspace', uiWorkspaceDouble() as never)
    await ctx.plugin({ inject: [...inject, 'conversation', 'sessions', 'uiWorkspace'], apply }).await()
    const section = (slots.entries('settings.section')[0]!
      .inject as unknown as () => AgentPresetSectionInjected)()
    await section.load()

    await section.makeDefault('minimal')

    expect(calls).not.toContain('select:minimal')
  })

  it('aligns Settings defaults with the current blank Session, never a running one', async () => {
    const { ctx, slots, calls } = await bench()
    declareRoot(slots)
    const conversation = declareConversation(slots)
    ctx.provide('conversation', {} as never)
    const sessionState = {
      current: 's1',
      byId: {
        s1: { id: 's1', blank: true, projectionValues: { agentPreset: 'standard' } },
      },
    }
    const sessions = sessionsDouble(ctx, sessionState)
    ctx.provide('sessions', sessions as never)
    ctx.provide('uiWorkspace', uiWorkspaceDouble() as never)
    await ctx.plugin({ inject: [...inject, 'conversation', 'sessions', 'uiWorkspace'], apply }).await()
    const section = (slots.entries('settings.section')[0]!
      .inject as unknown as () => AgentPresetSectionInjected)()
    const seat = (slots.entries('conversation.hero.agentPreset')[0]!
      .inject as unknown as (sessionId: SessionId) => AgentPresetSeatInjected)(brandString<SessionId>('s1'))
    await Promise.all([section.load(), seat.load()])

    await section.makeDefault('minimal')
    expect(calls.filter(call => call.startsWith('select:'))).toEqual(['select:minimal'])
    expect(seat.hooks.agentPresetSeat.getSnapshot().current).toBe('minimal')
    sessionState.byId.s1.projectionValues.agentPreset = 'minimal'

    expect(seat.hooks.agentPresetSeat.getSnapshot().current).toBe('minimal')

    sessionState.byId.s1.blank = false
    await section.makeDefault('standard')
    expect(calls.filter(call => call.startsWith('select:'))).toEqual(['select:minimal'])
    conversation()
  })

  it('reloads Host truth after a default save failure', async () => {
    const { ctx, slots, calls } = await bench({ failSettingsUpdate: true })
    ctx.provide('sessions', sessionsDouble(ctx, { byId: {} }) as never)
    declareRoot(slots)
    await ctx.plugin({ inject: [...inject], apply }).await()
    const section = (slots.entries('settings.section')[0]!
      .inject as unknown as () => AgentPresetSectionInjected)()
    await section.load()
    expect(section.hooks.agentPresetSection.getSnapshot().rows)
      .toEqual([{ id: 'standard', isDefault: true }])

    await section.makeDefault('minimal')

    expect(calls.filter(call => call === 'list')).toHaveLength(2)
    expect(section.hooks.agentPresetSection.getSnapshot()).toMatchObject({
      saving: false, error: 'settings write disconnected',
    })
  })

  it('applies the staged choice to the blank session the flow lands on', async () => {
    const { ctx, slots, calls } = await bench()
    declareRoot(slots)
    declareConversation(slots)
    ctx.provide('conversation', {} as never)
    const state: {
      current?: string
      byId: Record<string, {
        id: string
        blank: boolean
        projectionValues?: { agentPreset?: string | null }
      }>
    } = { byId: {} }
    const sessions = sessionsDouble(ctx, state)
    ctx.provide('sessions', sessions as never)
    ctx.provide('uiWorkspace', uiWorkspaceDouble() as never)
    await ctx.plugin({ inject: [...inject, 'conversation', 'sessions', 'uiWorkspace'], apply }).await()
    const injectSeat = slots.entries('conversation.hero.agentPreset')[0]!
      .inject as unknown as (sessionId?: SessionId) => AgentPresetSeatInjected
    const chip = injectSeat()

    await chip.load()
    // Picked on the hero screen, where there is no session yet.
    await chip.select('minimal')
    expect(calls).not.toContain('select:minimal')

    state.current = 's1'
    state.byId['s1'] = {
      id: 's1', blank: true, projectionValues: { agentPreset: 'standard' },
    }
    sessions.notify()
    const bound = injectSeat(brandString<SessionId>('s1'))
    await bound.load()

    // Connecting a workspace produced the session; the stage reaches it there.
    await vi.waitFor(() => { expect(calls).toContain('select:minimal') })
  })

  it('applies the stage to a session that records no preset of its own', async () => {
    const { ctx, slots, calls } = await bench()
    declareRoot(slots)
    declareConversation(slots)
    ctx.provide('conversation', {} as never)
    const sessions = sessionsDouble(ctx, {
      current: 's1',
      byId: { s1: { id: 's1', blank: true } },
    })
    ctx.provide('sessions', sessions as never)
    ctx.provide('uiWorkspace', uiWorkspaceDouble() as never)
    await ctx.plugin({ inject: [...inject, 'conversation', 'sessions', 'uiWorkspace'], apply }).await()
    const chip = (slots.entries('conversation.hero.agentPreset')[0]!
      .inject as unknown as (sessionId: SessionId) => AgentPresetSeatInjected)(brandString<SessionId>('s1'))

    await chip.load()
    await chip.select('minimal')

    // A session created before the deployment composed presets records none;
    // reading that as "already runs it" would drop the pick on the floor.
    expect(calls).toContain('select:minimal')
  })

  it('selects for a started Session that records no preset, through the composer chip', async () => {
    const { ctx, slots, calls } = await bench({ composed: 'standard', presets: [
      { id: 'standard', isDefault: true }, { id: 'chat', isDefault: false },
    ] })
    declareRoot(slots)
    declareConversation(slots)
    ctx.provide('conversation', {} as never)
    const sessions = sessionsDouble(ctx, {
      current: 'imported',
      byId: { imported: { id: 'imported', blank: false, projectionValues: { agentPreset: null, agentPresetSelectable: true } } },
    })
    ctx.provide('sessions', sessions as never)
    ctx.provide('uiWorkspace', uiWorkspaceDouble() as never)
    await ctx.plugin({ inject: [...inject, 'conversation', 'sessions', 'uiWorkspace'], apply }).await()
    const chip = slots.entries('conversation.input.left')[0]!.inject?.(brandString<SessionId>('imported') as never)
    if (chip === undefined || !isSeatFace(chip)) throw new Error('the composer chip injects no seat face')

    await chip.load()
    // The log names no preset, so the chip shows the one the Host composed the Agent under.
    expect(calls).toContain('composed:imported')
    expect(chip.hooks.agentPresetSeat.getSnapshot().current).toBe('standard')

    await expect(chip.select('chat')).resolves.toBeUndefined()
    expect(calls).toContain('select:chat')
    expect(chip.hooks.agentPresetSeat.getSnapshot().current).toBe('chat')
  })

  it('shares one notice dismissal between the composer chips of every Session, and keeps stepping aside per Session', async () => {
    const { ctx, slots } = await bench({ composed: 'standard', presets: [
      { id: 'standard', isDefault: true }, { id: 'chat', isDefault: false },
    ] })
    declareRoot(slots)
    declareConversation(slots)
    ctx.provide('conversation', {} as never)
    const imported = { blank: false, projectionValues: { agentPreset: null, agentPresetSelectable: true } }
    ctx.provide('sessions', sessionsDouble(ctx, {
      current: 'first',
      byId: { first: { id: 'first', ...imported }, second: { id: 'second', ...imported } },
    }) as never)
    ctx.provide('uiWorkspace', uiWorkspaceDouble() as never)
    await ctx.plugin({ inject: [...inject, 'conversation', 'sessions', 'uiWorkspace'], apply }).await()
    const entry = slots.entries('conversation.input.left')[0]!
    const first = entry.inject?.(brandString<SessionId>('first') as never)
    const second = entry.inject?.(brandString<SessionId>('second') as never)
    if (first === undefined || !isComposerSeatFace(first) || second === undefined || !isComposerSeatFace(second)) {
      throw new Error('the composer chip injects no notice face')
    }
    expect(first.hooks.composerNoticeDismissed.getSnapshot()).toBe(false)
    expect(second.hooks.composerNoticeDismissed.getSnapshot()).toBe(false)

    // Stepping aside for the editor is remembered per Session and is not a dismissal.
    first.yieldComposerNotice()
    first.yieldComposerNotice()
    expect(second.hooks.composerNoticeYielded.getSnapshot()).toEqual(['first'])
    second.yieldComposerNotice()
    expect(first.hooks.composerNoticeYielded.getSnapshot()).toEqual(['first', 'second'])
    expect(first.hooks.composerNoticeDismissed.getSnapshot()).toBe(false)

    first.dismissComposerNotice()

    expect(second.hooks.composerNoticeDismissed.getSnapshot()).toBe(true)
  })

  it('forgets the stage once it has been spent', async () => {
    const { ctx, slots, calls } = await bench()
    declareRoot(slots)
    declareConversation(slots)
    ctx.provide('conversation', {} as never)
    const state = {
      current: 's1',
      byId: {
        s1: { id: 's1', blank: true, projectionValues: { agentPreset: 'standard' } },
      },
    }
    const sessions = sessionsDouble(ctx, state)
    ctx.provide('sessions', sessions as never)
    ctx.provide('uiWorkspace', uiWorkspaceDouble() as never)
    await ctx.plugin({ inject: [...inject, 'conversation', 'sessions', 'uiWorkspace'], apply }).await()
    const chip = (slots.entries('conversation.hero.agentPreset')[0]!
      .inject as unknown as (sessionId: SessionId) => AgentPresetSeatInjected)(brandString<SessionId>('s1'))

    await chip.load()
    await chip.select('minimal')
    const spent = calls.filter(call => call === 'select:minimal').length
    sessions.notify()
    sessions.notify()

    // Every later list movement would re-apply a stage that was not cleared,
    // switching sessions the user never picked for.
    await Promise.resolve()
    expect(calls.filter(call => call === 'select:minimal')).toHaveLength(spent)
  })

  it.each(['standard', 'cordis', 'mine', 'ptc', 'minimal']
    .flatMap(preset => ['unbound', 'inactive bound'].map(source => ({ preset, source }))))(
    'clears the staged $preset choice on Coding Tools off without changing the Session ($source)', async ({ preset, source }) => {
      const { ctx, slots, calls, setDeveloperTools } = await bench({ presets: [
        ...ROSTER_MOVED.value.presets, { id: 'ptc', isDefault: false },
        { id: 'cordis', isDefault: false }, { id: 'mine', name: 'Mine', isDefault: false },
      ] })
      declareRoot(slots)
      declareConversation(slots)
      ctx.provide('conversation', {} as never)
      const state: {
        current?: string
        byId: Record<string, { id: string; blank: boolean; projectionValues?: { agentPreset?: string | null } }>
      } = {
        byId: { s1: { id: 's1', blank: true, projectionValues: { agentPreset: 'minimal' } } },
      }
      const sessions = sessionsDouble(ctx, state)
      ctx.provide('sessions', sessions as never)
      ctx.provide('uiWorkspace', uiWorkspaceDouble() as never)
      await ctx.plugin({ inject: [...inject, 'conversation', 'sessions', 'uiWorkspace'], apply }).await()
      const injectSeat = slots.entries('conversation.hero.agentPreset')[0]!
        .inject as (sessionId?: SessionId) => AgentPresetSeatInjected & Record<string, unknown>
      const chip = injectSeat(source === 'unbound' ? undefined : brandString<SessionId>('s1'))
      await chip.load()
      await chip.select(preset)
      await setDeveloperTools(false)
      await vi.waitFor(() => { expect(calls.filter(call => call.startsWith('settings:'))).toEqual(['settings:{"selectedDefault":"standard"}']) })
      await chip.load()
      expect(chip.hooks.agentPresetSeat.getSnapshot().current).toBe('standard')
      expect(calls.filter(call => call.startsWith('select:'))).toEqual([])

      state.current = 's1'
      const bound = injectSeat(brandString<SessionId>('s1'))
      sessions.notify()
      await bound.load()
      expect(calls.filter(call => call.startsWith('select:'))).toEqual([])
      expect(bound.hooks.agentPresetSeat.getSnapshot().current).toBe('minimal')
      if (['standard', 'cordis', 'mine'].includes(preset)) {
        await bound.select(preset)
        expect(calls.filter(call => call.startsWith('select:'))).toEqual([`select:${preset}`])
        expect(bound.hooks.agentPresetSeat.getSnapshot().current).toBe(preset)
      }
      await ctx.fiber.dispose()
    },
  )

  it('does not cancel an in-flight preset selection when Coding Tools turn off', async () => {
    const selection = Promise.withResolvers<undefined>()
    const b = await bench({ selectGate: selection.promise, presets: ROSTER_MOVED.value.presets })
    try {
      declareRoot(b.slots)
      declareConversation(b.slots)
      b.ctx.provide('conversation', {} as never)
      b.ctx.provide('sessions', sessionsDouble(b.ctx, {
        current: 's1', byId: { s1: { id: 's1', blank: true, projectionValues: { agentPreset: 'standard' } } },
      }) as never)
      b.ctx.provide('uiWorkspace', uiWorkspaceDouble() as never)
      await b.ctx.plugin({ inject: [...inject], apply }).await()
      const chip = (b.slots.entries('conversation.hero.agentPreset')[0]!
        .inject as (sessionId: SessionId) => AgentPresetSeatInjected & Record<string, unknown>)(brandString<SessionId>('s1'))
      await chip.load()
      const selecting = chip.select('minimal')
      expect(chip.hooks.agentPresetSeat.getSnapshot().busy).toBe(true)
      await b.setDeveloperTools(false)
      await vi.waitFor(() => { expect(b.calls.filter(call => call.startsWith('settings:'))).toEqual(['settings:{"selectedDefault":"standard"}']) })
      expect(b.calls.filter(call => call.startsWith('select:'))).toEqual(['select:minimal'])
      selection.resolve(undefined)
      await selecting
      expect(chip.hooks.agentPresetSeat.getSnapshot()).toMatchObject({ current: 'minimal', busy: false })
      expect(b.calls.filter(call => call.startsWith('select:'))).toEqual(['select:minimal'])
    } finally {
      selection.resolve(undefined)
      await b.ctx.fiber.dispose()
    }
  })

  it('does not reset a default during bootstrap or after accepting Coding Tools on', async () => {
    const described = Promise.withResolvers<undefined>()
    const b = await bench({ describeGate: described.promise, presets: ROSTER_MOVED.value.presets })
    b.ctx.provide('sessions', sessionsDouble(b.ctx, { byId: {} }) as never)
    declareRoot(b.slots)
    await b.ctx.plugin({ inject: [...inject], apply }).await()
    expect(b.ctx.configForms.developerTools.enabled.getSnapshot()).toBe(false)
    await Promise.resolve()
    expect(b.calls.filter(call => call.startsWith('settings:'))).toEqual([])
    described.resolve(undefined)
    await vi.waitFor(() => { expect(b.ctx.configForms.developerTools.enabled.getSnapshot()).toBe(true) })
    expect(b.calls.filter(call => call.startsWith('settings:'))).toEqual([])
    await b.ctx.fiber.dispose()
  })

  it.each(['ptc', 'minimal'])('resets an accepted disabled %s default once, without restoring it on enable', async (id) => {
    const b = await bench({ developerToolsEnabled: false, presets: [
      { id: 'standard', isDefault: false }, { id, isDefault: true },
    ] })
    b.ctx.provide('sessions', sessionsDouble(b.ctx, { byId: {} }) as never)
    declareRoot(b.slots)
    await b.ctx.plugin({ inject: [...inject], apply }).await()
    await vi.waitFor(() => { expect(b.calls.filter(call => call.startsWith('settings:'))).toEqual(['settings:{"selectedDefault":"standard"}']) })
    const section = (b.slots.entries('settings.section')[0]!.inject as () => AgentPresetSectionInjected & Record<string, unknown>)()
    await vi.waitFor(() => { expect(section.hooks.agentPresetSection.getSnapshot().rows.find(row => row.isDefault)?.id).toBe('standard') })
    await b.setDeveloperTools(true)
    expect(b.calls.filter(call => call.startsWith('settings:'))).toEqual(['settings:{"selectedDefault":"standard"}'])
    expect(section.hooks.agentPresetSection.getSnapshot().rows.find(row => row.isDefault)?.id).toBe('standard')
    await b.ctx.fiber.dispose()
  })

  it.each([['standard', undefined], ['cordis', undefined], ['mine', 'Mine'], ['ptc', 'Custom PTC'], ['minimal', 'Custom Minimal']] as const)(
    'keeps the allowed default %s (%s) when Coding Tools are disabled', async (id, name) => {
      const b = await bench({ developerToolsEnabled: false, presets: [
        { id, isDefault: true, ...(name === undefined ? {} : { name }) },
        ...(id === 'standard' ? [] : [{ id: 'standard', isDefault: false }]),
      ] })
      b.ctx.provide('sessions', sessionsDouble(b.ctx, { byId: {} }) as never)
      declareRoot(b.slots)
      await b.ctx.plugin({ inject: [...inject], apply }).await()
      const section = (b.slots.entries('settings.section')[0]!.inject as () => AgentPresetSectionInjected & Record<string, unknown>)()
      await section.load()
      await Promise.resolve()
      expect(b.calls.filter(call => call.startsWith('settings:'))).toEqual([])
      expect(section.hooks.agentPresetSection.getSnapshot().rows.find(row => row.isDefault)?.id).toBe(id)
      await b.ctx.fiber.dispose()
    },
  )

  it('resets an existing hidden default when the accepted preference turns off', async () => {
    const b = await bench({ presets: ROSTER_MOVED.value.presets })
    b.ctx.provide('sessions', sessionsDouble(b.ctx, { byId: {} }) as never)
    declareRoot(b.slots)
    await b.ctx.plugin({ inject: [...inject], apply }).await()
    expect(b.calls.filter(call => call.startsWith('settings:'))).toEqual([])
    await b.setDeveloperTools(false)
    await vi.waitFor(() => { expect(b.calls.filter(call => call.startsWith('settings:'))).toEqual(['settings:{"selectedDefault":"standard"}']) })
    await b.ctx.fiber.dispose()
  })

  it('corrects a hidden default when accepted settings arrive as the previous reconciliation settles', async () => {
    const b = await bench({ presets: ROSTER_MOVED.value.presets })
    b.ctx.provide('sessions', sessionsDouble(b.ctx, { byId: {} }) as never)
    declareRoot(b.slots)
    const answer = await b.ctx.remote.settings.describe()
    if (!answer.ok) throw new Error(answer.error.message)
    const describe = vi.spyOn(b.ctx.remote.settings, 'describe').mockResolvedValue({
      ...answer,
      value: { ...answer.value, namespaces: answer.value.namespaces.map(row => row.ns === 'ui-settings'
        ? { ...row, value: { enabled: false } } : row) },
    })
    const disabled = Promise.withResolvers<undefined>()
    const reconcile = vi.spyOn(AgentPresetSectionController.prototype, 'reconcileCodingTools')
      .mockImplementationOnce(function (this: AgentPresetSectionController, shouldReset) {
        reconcile.mockRestore()
        const result = this.reconcileCodingTools(shouldReset)
        // The real settings mirror publishes its already-answered read while
        // the prior reconciliation's promise is settling.
        void result.then(() => { void b.setDeveloperTools(false).then(() => { disabled.resolve(undefined) }, disabled.reject) })
        return result
      })
    try {
      await b.ctx.plugin({ inject: [...inject], apply }).await()
      await disabled.promise
      expect(b.calls.filter(call => call.startsWith('settings:'))).toEqual(['settings:{"selectedDefault":"standard"}'])
    } finally {
      await b.ctx.fiber.dispose()
      reconcile.mockRestore()
      describe.mockRestore()
    }
  })

  it.each([['cordis', true], ['mine', true], ['ptc', true], ['minimal', true], ['ptc', false], ['minimal', false]] as const)(
    'resets only the default while the current task uses %s (blank: %s)', async (preset, blank) => {
      const b = await bench({ presets: [
        { id: 'standard', isDefault: false }, { id: 'minimal', isDefault: true }, { id: 'ptc', isDefault: false },
        { id: 'cordis', isDefault: false }, { id: 'mine', name: 'Mine', isDefault: false },
      ] })
      declareRoot(b.slots)
      declareConversation(b.slots)
      b.ctx.provide('conversation', {} as never)
      b.ctx.provide('sessions', sessionsDouble(b.ctx, {
        current: 'blank', byId: { blank: { id: 'blank', blank, projectionValues: { agentPreset: preset } } },
      }) as never)
      b.ctx.provide('uiWorkspace', uiWorkspaceDouble() as never)
      await b.ctx.plugin({ inject: [...inject], apply }).await()
      const chip = (b.slots.entries('conversation.hero.agentPreset')[0]!.inject as (id: SessionId) => AgentPresetSeatInjected & Record<string, unknown>)(brandString<SessionId>('blank'))
      await chip.load()
      expect(chip.hooks.agentPresetSeat.getSnapshot().current).toBe(preset)
      await b.setDeveloperTools(false)
      await vi.waitFor(() => { expect(b.calls.filter(call => call.startsWith('settings:'))).toEqual(['settings:{"selectedDefault":"standard"}']) })
      await chip.load()
      expect(b.calls.filter(call => call.startsWith('select:'))).toEqual([])
      expect(chip.hooks.agentPresetSeat.getSnapshot().current).toBe(preset)
      if (blank) {
        const section = (b.slots.entries('settings.section')[0]!.inject as () => AgentPresetSectionInjected & Record<string, unknown>)()
        await section.makeDefault('cordis')
        expect(b.calls.filter(call => call.startsWith('select:'))).toEqual(preset === 'cordis' ? [] : ['select:cordis'])
        expect(chip.hooks.agentPresetSeat.getSnapshot().current).toBe('cordis')
      }
      await b.ctx.fiber.dispose()
    },
  )

  it('does not correct a default when settings first arrive after the feature is disposed', async () => {
    const described = Promise.withResolvers<undefined>()
    const b = await bench({ describeGate: described.promise, developerToolsEnabled: false, presets: ROSTER_MOVED.value.presets })
    b.ctx.provide('sessions', sessionsDouble(b.ctx, { byId: {} }) as never)
    declareRoot(b.slots)
    const feature = b.ctx.plugin({ inject: [...inject], apply })
    await feature.await()
    await feature.dispose()
    described.resolve(undefined)
    await vi.waitFor(() => { expect(b.ctx.configForms.get('ui-settings').getSnapshot().status).toBe('ready') })
    expect(b.calls.filter(call => call.startsWith('settings:'))).toEqual([])
    expect(b.calls.filter(call => call.startsWith('select:'))).toEqual([])
    await b.ctx.fiber.dispose()
  })

  it('exposes a refused correction without repeatedly writing the same default', async () => {
    const b = await bench({ failSettingsUpdate: true, presets: ROSTER_MOVED.value.presets })
    b.ctx.provide('sessions', sessionsDouble(b.ctx, { byId: {} }) as never)
    declareRoot(b.slots)
    await b.ctx.plugin({ inject: [...inject], apply }).await()
    const section = (b.slots.entries('settings.section')[0]!.inject as () => AgentPresetSectionInjected & Record<string, unknown>)()
    await b.setDeveloperTools(false)
    await vi.waitFor(() => { expect(section.hooks.agentPresetSection.getSnapshot().error).toBe('settings write disconnected') })
    expect(b.calls.filter(call => call.startsWith('settings:'))).toEqual(['settings:{"selectedDefault":"standard"}'])
    expect(section.hooks.agentPresetSection.getSnapshot().rows.find(row => row.isDefault)?.id).toBe('minimal')
    await b.ctx.fiber.dispose()
  })


  it('loads the header label from the shared roster store', async () => {
    const { ctx, slots, calls } = await bench()
    declareRoot(slots)
    declareConversation(slots)
    ctx.provide('conversation', {} as never)
    ctx.provide('sessions', sessionsDouble(ctx, { byId: {} }) as never)
    ctx.provide('uiWorkspace', uiWorkspaceDouble() as never)
    await ctx.plugin({ inject: [...inject, 'conversation', 'sessions', 'uiWorkspace'], apply }).await()
    const label = headerLabelInjected(slots)

    await label.load()

    expect(label.hooks.agentPresets.getSnapshot().options).toEqual([{ id: 'standard' }])
    expect(await label.readLabel(brandString<SessionId>('s1'))).toEqual({ id: 'ptc', name: 'My workflow' })
    expect(calls).toContain('label:s1')
  })

  it('returns no session label when the Host refuses its scoped read', async () => {
    const { ctx, slots, calls } = await bench({ labelRefused: true })
    declareRoot(slots)
    declareConversation(slots)
    ctx.provide('conversation', {} as never)
    ctx.provide('sessions', sessionsDouble(ctx, { byId: {} }) as never)
    ctx.provide('uiWorkspace', uiWorkspaceDouble() as never)
    await ctx.plugin({ inject: [...inject, 'conversation', 'sessions', 'uiWorkspace'], apply }).await()
    const label = headerLabelInjected(slots)

    expect(await label.readLabel(brandString<SessionId>('s1'))).toBeNull()
    expect(calls).toContain('label:s1')
  })

  it('stages the creator preset and starts a session from the section', async () => {
    const { ctx, slots } = await bench()
    declareRoot(slots)
    const conversation = declareConversation(slots)
    ctx.provide('conversation', {} as never)
    ctx.provide('sessions', sessionsDouble(ctx, { byId: {} }) as never)
    const uiWorkspace = uiWorkspaceDouble()
    ctx.provide('uiWorkspace', uiWorkspace as never)
    await ctx.plugin({ inject: [...inject, 'conversation', 'sessions', 'uiWorkspace'], apply }).await()
    const section = (slots.entries('settings.section')[0]!.inject as unknown as () => AgentPresetSectionInjected)()
    const injectSeat = slots.entries('conversation.hero.agentPreset')[0]!
      .inject as unknown as (sessionId?: SessionId) => AgentPresetSeatInjected
    const seat = injectSeat()

    await section.load()
    section.startCreatorDraft?.()

    // The pick is staged on the chip's own controller — the session the
    // workspace start produces is what the stage lands on — and exactly one
    // new-session flow began.
    expect(section.startCreatorDraft).toBeDefined()
    expect(seat.hooks.agentPresetSeat.getSnapshot().current).toBe('cordis')
    expect(uiWorkspace.starts).toEqual([{ workspaceId: undefined, options: { clearPreviousDraft: false, agentPreset: 'cordis' } }])

    // A cross-screen stage carries the introduce cue; the chip acknowledges
    // it once, and a repeat acknowledgement leaves the snapshot untouched.
    expect(seat.hooks.agentPresetSeat.getSnapshot().introduce).toBe(true)
    seat.introduced()
    const acknowledged = seat.hooks.agentPresetSeat.getSnapshot()
    expect(acknowledged.introduce).toBe(false)
    seat.introduced()
    expect(seat.hooks.agentPresetSeat.getSnapshot()).toBe(acknowledged)
    conversation()
  })

  it('stages Creator only on a main blank that does not list another preset', async () => {
    const { ctx, slots, calls } = await bench()
    declareRoot(slots)
    const conversation = declareConversation(slots)
    ctx.provide('conversation', {} as never)
    const state = {
      current: 's1',
      byId: { s1: { id: 's1', blank: true, projectionValues: { agentPreset: 'standard' } } },
    }
    const sessions = sessionsDouble(ctx, state)
    ctx.provide('sessions', sessions as never)
    const uiWorkspace = uiWorkspaceDouble()
    ctx.provide('uiWorkspace', uiWorkspace as never)
    await ctx.plugin({ inject: [...inject, 'conversation', 'sessions', 'uiWorkspace'], apply }).await()
    const section = (slots.entries('settings.section')[0]!.inject as unknown as () => AgentPresetSectionInjected)()
    const injectSeat = slots.entries('conversation.hero.agentPreset')[0]!
      .inject as unknown as (sessionId?: SessionId) => AgentPresetSeatInjected
    const seat = injectSeat(brandString<SessionId>('s1'))

    await seat.load()
    await section.load()
    section.startCreatorDraft?.()
    expect(uiWorkspace.starts).toEqual([{ workspaceId: undefined, options: { clearPreviousDraft: false, agentPreset: 'cordis' } }])

    // Navigation opens another blank for Creator, so the Standard main blank is neither staged nor switched.
    expect(seat.hooks.agentPresetSeat.getSnapshot().current).toBe('standard')
    sessions.notify()
    await Promise.resolve()
    expect(seat.hooks.agentPresetSeat.getSnapshot().current).toBe('standard')
    expect(calls).not.toContain('select:cordis')

    // A blank whose listed preset is already Creator is staged and follows its projection.
    state.byId.s1 = { id: 's1', blank: true, projectionValues: { agentPreset: 'cordis' } }
    sessions.notify()
    section.startCreatorDraft?.()
    await vi.waitFor(() => { expect(seat.hooks.agentPresetSeat.getSnapshot().current).toBe('cordis') })
    expect(seat.hooks.agentPresetSeat.getSnapshot().introduce).toBe(true)
    expect(calls).not.toContain('select:cordis')
    conversation()
  })

  it.each([false, true])('keeps the bound Creator outcome when the roster load lands late (refused: %s)', async (refused) => {
    const selection = Promise.withResolvers<undefined>()
    const { ctx, slots, calls } = await bench({ selectGate: selection.promise })
    declareRoot(slots)
    const conversation = declareConversation(slots)
    ctx.provide('conversation', {} as never)
    const state: {
      current?: string
      byId: Record<string, {
        id: string
        blank: boolean
        projectionValues?: { agentPreset?: string | null }
      }>
    } = { byId: {} }
    const sessions = sessionsDouble(ctx, state)
    ctx.provide('sessions', sessions as never)
    ctx.provide('uiWorkspace', uiWorkspaceDouble() as never)
    await ctx.plugin({ inject: [...inject, 'conversation', 'sessions', 'uiWorkspace'], apply }).await()
    const section = (slots.entries('settings.section')[0]!.inject as unknown as () => AgentPresetSectionInjected)()
    const injectSeat = slots.entries('conversation.hero.agentPreset')[0]!
      .inject as unknown as (sessionId?: SessionId) => AgentPresetSeatInjected
    const unboundSeat = injectSeat()

    await section.load()
    section.startCreatorDraft?.()
    state.current = 's1'
    state.byId['s1'] = { id: 's1', blank: true }
    sessions.notify()
    const boundSeat = injectSeat(brandString<SessionId>('s1'))
    const loading = boundSeat.load()
    await vi.waitFor(() => { expect(calls).toContain('select:cordis') })
    if (refused) selection.reject(new Error('Creator failed to mount'))
    else selection.resolve(undefined)
    await loading
    await vi.waitFor(() => { expect(boundSeat.hooks.agentPresetSeat.getSnapshot().busy).toBe(false) })

    // The chip mounts with the flow's session, so its roster load can land
    // AFTER the stage was consumed; the session's own composition is what
    // the display must keep — not the deployment default.
    state.byId['s1'] = {
      id: 's1', blank: true, projectionValues: { agentPreset: refused ? null : 'cordis' },
    }
    await boundSeat.load()

    expect(boundSeat.hooks.agentPresetSeat.getSnapshot()).toMatchObject({
      current: refused ? '' : 'cordis',
      error: refused ? { preset: { id: 'cordis' }, reason: 'Creator failed to mount' } : null,
    })
    expect(unboundSeat.hooks.agentPresetSeat.getSnapshot().error).toBeNull()
    boundSeat.dismissRefusal(boundSeat.hooks.agentPresetSeat.getSnapshot().error)
    expect(boundSeat.hooks.agentPresetSeat.getSnapshot().error).toBe(refused ? 'Creator failed to mount' : null)
    conversation()
  })

  it('offers no creator draft while the conversation flow is absent', async () => {
    const { ctx, slots } = await bench()
    ctx.provide('sessions', sessionsDouble(ctx, { byId: {} }) as never)
    declareRoot(slots)

    await ctx.plugin({ inject: [...inject], apply }).await()

    // No conversation scope mounted: the face omits the affordance and the
    // section hides its button rather than staging into nowhere.
    const section = (slots.entries('settings.section')[0]!.inject as unknown as () => AgentPresetSectionInjected)()
    expect(section.startCreatorDraft).toBeUndefined()
  })
})

/** Official presets plus one custom preset whose id and name must not leave the Client. */
const ANALYTICS_ROSTER: AgentPresetRow[] = [
  { id: 'standard', isDefault: true }, { id: 'cordis', isDefault: false },
  { id: 'ptc', isDefault: false }, { id: 'minimal', isDefault: false },
  { id: 'private-id', name: 'Private name', isDefault: false },
]

/**
 * Mount the picker with a recording analytics service. Without `bound` the chip
 * is the unbound new-session seat; otherwise it binds Session `blank`, which is
 * the main view's current Session unless `current` is false.
 */
async function analyticsBench(
  options: Parameters<typeof bench>[0] = {},
  bound?: { preset?: string; blank: boolean; current?: boolean },
) {
  const b = await bench({ presets: ANALYTICS_ROSTER, ...options })
  declareRoot(b.slots)
  declareConversation(b.slots)
  b.ctx.provide('conversation', {} as never)
  const sessions = sessionsDouble(b.ctx, bound === undefined ? { byId: {} } : {
    ...bound.current === false ? {} : { current: 'blank' },
    byId: { blank: {
      id: 'blank', blank: bound.blank,
      projectionValues: bound.preset === undefined ? {} : { agentPreset: bound.preset },
    } },
  })
  b.ctx.provide('sessions', sessions as never)
  b.ctx.provide('uiWorkspace', uiWorkspaceDouble() as never)
  const track = vi.fn()
  b.ctx.provide('productAnalytics', { enabled: true, track } as never)
  await b.ctx.plugin({ inject: [...inject], apply }).await()
  const seat = (b.slots.entries('conversation.hero.agentPreset')[0]!.inject as
    (sessionId?: SessionId) => AgentPresetSeatInjected & Record<string, unknown>)(
    bound === undefined ? undefined : brandString<SessionId>('blank'))
  await seat.load()
  return { ...b, seat, sessions, track }
}

describe('agent preset switch analytics', () => {
  it('reports unbound picks staged for the next Session, except equal modes and custom targets', async () => {
    const b = await analyticsBench()
    try {
      await expect(b.seat.select('cordis')).resolves.toBeUndefined()
      expect(b.track).toHaveBeenCalledExactlyOnceWith('agent_preset_switch', {
        switch_from: 'standard', switch_to: 'creator', code_work_view_enabled: true,
      })
      await b.seat.select('cordis')
      expect(b.track).toHaveBeenCalledOnce()
      await b.seat.select('private-id')
      expect(b.track).toHaveBeenCalledOnce()
      await b.seat.select('ptc')
      expect(b.track).toHaveBeenLastCalledWith('agent_preset_switch', {
        switch_from: 'other', switch_to: 'ptc', code_work_view_enabled: true,
      })
      expect(b.track).toHaveBeenCalledTimes(2)
      expect(b.calls.filter(call => call.startsWith('select:'))).toEqual([])
      expect(JSON.stringify(b.track.mock.calls)).not.toContain('private-id')
      expect(JSON.stringify(b.track.mock.calls)).not.toContain('Private name')
    } finally { await b.ctx.fiber.dispose() }
  })

  it('reports a bound pick once the Host applies it, and ignores picks made while it is pending', async () => {
    const gate = Promise.withResolvers<undefined>()
    const b = await analyticsBench({ selectGate: gate.promise }, { preset: 'standard', blank: true })
    try {
      const selecting = b.seat.select('minimal')
      await expect(b.seat.select('cordis')).resolves.toBeUndefined()
      expect(b.track).not.toHaveBeenCalled()
      gate.resolve(undefined)
      await expect(selecting).resolves.toBeUndefined()
      expect(b.calls.filter(call => call.startsWith('select:'))).toEqual(['select:minimal'])
      expect(b.track).toHaveBeenCalledExactlyOnceWith('agent_preset_switch', {
        switch_from: 'standard', switch_to: 'minimal', code_work_view_enabled: true,
      })
    } finally { gate.resolve(undefined); await b.ctx.fiber.dispose() }
  })

  it('does not report a bound pick that only waits for its Session to become current', async () => {
    const b = await analyticsBench({}, { preset: 'standard', blank: true, current: false })
    try {
      await b.seat.select('cordis')
      expect(b.seat.hooks.agentPresetSeat.getSnapshot().current).toBe('cordis')
      expect(b.calls.filter(call => call.startsWith('select:'))).toEqual([])
      expect(b.track).not.toHaveBeenCalled()
    } finally { await b.ctx.fiber.dispose() }
  })

  it.each([
    { name: 'a started Session', options: {}, bound: { preset: 'standard', blank: false } },
    { name: 'a Host result other than the pick', options: { selectResult: 'standard' }, bound: { preset: 'standard', blank: true } },
    { name: 'an unknown source mode', options: {}, bound: { blank: true } },
  ])('does not report $name', async ({ options, bound }) => {
    const b = await analyticsBench(options, bound)
    try {
      await expect(b.seat.select('cordis')).resolves.toBeUndefined()
      expect(b.track).not.toHaveBeenCalled()
    } finally { await b.ctx.fiber.dispose() }
  })

  it.each(['refused', 'thrown'] as const)('returns the reason of a %s pick without reporting it', async (failure) => {
    const gate = Promise.withResolvers<undefined>()
    const b = await analyticsBench(
      { selectGate: gate.promise, selectRefused: failure === 'refused' },
      { preset: 'standard', blank: true },
    )
    try {
      const selecting = b.seat.select('cordis')
      if (failure === 'thrown') gate.reject(new Error('connection lost'))
      else gate.resolve(undefined)
      await expect(selecting).resolves.toBe(failure === 'thrown' ? 'connection lost' : 'selection refused')
      expect(b.track).not.toHaveBeenCalled()
    } finally { gate.resolve(undefined); await b.ctx.fiber.dispose() }
  })

  it('records the Coding Tools setting known at the pick and reports nothing while it is unknown', async () => {
    const described = Promise.withResolvers<undefined>()
    const b = await analyticsBench({ describeGate: described.promise })
    try {
      expect(b.ctx.configForms.get('ui-settings').getSnapshot().value).toBeUndefined()
      await b.seat.select('cordis')
      expect(b.track).not.toHaveBeenCalled()
      described.resolve(undefined)
      await vi.waitFor(() => { expect(b.ctx.configForms.get('ui-settings').getSnapshot().status).toBe('ready') })
      expect(b.track).not.toHaveBeenCalled()
      // Turning Coding Tools off clears the stage, so the chip falls back to the default.
      await b.setDeveloperTools(false)
      expect(b.seat.hooks.agentPresetSeat.getSnapshot().current).toBe('standard')
      await b.seat.select('cordis')
      expect(b.track).toHaveBeenCalledExactlyOnceWith('agent_preset_switch', {
        switch_from: 'standard', switch_to: 'creator', code_work_view_enabled: false,
      })
    } finally { described.resolve(undefined); await b.ctx.fiber.dispose() }
  })

  it('does not report a default change or its blank-Session synchronization', async () => {
    const b = await analyticsBench({}, { preset: 'standard', blank: true })
    try {
      const section = (b.slots.entries('settings.section')[0]!.inject as
        () => AgentPresetSectionInjected & Record<string, unknown>)()
      await section.load()
      await section.makeDefault('minimal')
      expect(b.calls).toContain('select:minimal')
      expect(b.track).not.toHaveBeenCalled()
    } finally { await b.ctx.fiber.dispose() }
  })
})

describe('AgentPresetSeatController reconciliation', () => {
  it.each([
    { refuseFirst: false, refuseLatest: false },
    { refuseFirst: false, refuseLatest: true },
    { refuseFirst: true, refuseLatest: false },
    { refuseFirst: true, refuseLatest: true },
  ])('waits for a newer Settings selection (first refused: $refuseFirst, latest refused: $refuseLatest)', async ({ refuseFirst, refuseLatest }) => {
    const refusal = { ok: false as const, error: new RemoteError('gateway/internal', 'selection refused', {}) }
    type Outcome = { ok: true; value: string } | typeof refusal
    const requests: { preset: string; outcome: ReturnType<typeof Promise.withResolvers<Outcome>> }[] = []
    const session = { id: brandString<SessionId>('blank'), blank: true, projectionValues: { agentPreset: 'standard' } }
    const controller = new AgentPresetSeatController({
      ...developerTools(),
      remote: { agentPresets: { select: (_id: SessionId, preset: string) => {
        const outcome = Promise.withResolvers<Outcome>()
        requests.push({ preset, outcome })
        return outcome.promise
      } } },
    } as never, () => session)
    const first = controller.select('minimal')
    let settingsSettled = false
    const settings = controller.syncBlankSession(session.id, 'cordis').finally(() => { settingsSettled = true })
    await controller.apply()
    expect(requests.map(request => request.preset)).toEqual(['minimal'])
    requests[0]!.outcome.resolve(refuseFirst ? refusal : { ok: true, value: 'minimal' })
    await first
    expect(requests.map(request => request.preset)).toEqual(['minimal', 'cordis'])
    expect(settingsSettled).toBe(false)
    await controller.apply()
    expect(requests).toHaveLength(2)
    requests[1]!.outcome.resolve(refuseLatest ? refusal : { ok: true, value: 'cordis' })
    await expect(settings).resolves.toBe(refuseLatest ? 'selection refused' : undefined)
    expect(controller.store.getSnapshot()).toMatchObject({
      current: refuseLatest ? 'standard' : 'cordis', busy: false,
      error: refuseLatest ? { preset: { id: 'cordis' }, reason: 'selection refused' } : null,
    })
  })

  it.each([false, true])('preserves a stage created while an earlier selection is pending (refused: %s)', async (refused) => {
    const refusal = { ok: false as const, error: new RemoteError('gateway/internal', 'selection refused', {}) }
    const firstReply = Promise.withResolvers<{ ok: true; value: string } | typeof refusal>()
    const select = vi.fn((_id: SessionId, preset: string) => preset === 'minimal'
      ? firstReply.promise
      : Promise.resolve({ ok: true as const, value: preset }))
    const controller = new AgentPresetSeatController({ ...developerTools(), remote: { agentPresets: { select } } } as never,
      () => ({ id: brandString<SessionId>('blank'), blank: true, projectionValues: { agentPreset: 'standard' } }))
    const first = controller.select('minimal')
    controller.stage('cordis', true)
    await controller.apply()
    expect(select).toHaveBeenCalledOnce()
    firstReply.resolve(refused ? refusal : { ok: true, value: 'minimal' })
    await first
    expect(controller.store.getSnapshot().current).toBe('cordis')
    await controller.apply()
    expect(select.mock.calls.map(call => call[1])).toEqual(['minimal', 'cordis'])
  })

  it.each([false, true])('serializes Settings choices and preserves each refusal (middle refused: %s)', async (refused) => {
    const refusal = { ok: false as const, error: new RemoteError('gateway/internal', 'selection refused', {}) }
    type Outcome = { ok: true; value: string } | typeof refusal
    const requests: { preset: string; outcome: ReturnType<typeof Promise.withResolvers<Outcome>> }[] = []
    const session = { id: brandString<SessionId>('blank'), blank: true, projectionValues: { agentPreset: 'standard' } }
    const controller = new AgentPresetSeatController({
      ...developerTools(),
      remote: { agentPresets: { select: (_id: SessionId, preset: string) => {
        const outcome = Promise.withResolvers<Outcome>()
        requests.push({ preset, outcome })
        return outcome.promise
      } } },
    } as never, () => session)
    const first = controller.select('minimal')
    const second = controller.syncBlankSession(session.id, 'cordis')
    const third = controller.syncBlankSession(session.id, 'coding')
    expect(requests.map(request => request.preset)).toEqual(['minimal'])
    requests[0]!.outcome.resolve({ ok: true, value: 'minimal' })
    await first
    expect(requests.map(request => request.preset)).toEqual(['minimal', 'cordis'])
    requests[1]!.outcome.resolve(refused ? refusal : { ok: true, value: 'cordis' })
    await expect(second).resolves.toBe(refused ? 'selection refused' : undefined)
    expect(requests.map(request => request.preset)).toEqual(['minimal', 'cordis', 'coding'])
    requests[2]!.outcome.resolve({ ok: true, value: 'coding' })
    await third
    expect(controller.store.getSnapshot()).toMatchObject({ current: 'coding', busy: false })
  })

  it('does not apply a waiting Settings choice to a replacement binding', async () => {
    const reply = Promise.withResolvers<{ ok: true; value: string }>()
    const select = vi.fn(() => reply.promise)
    let current = { id: brandString<SessionId>('first'), blank: true, projectionValues: { agentPreset: 'standard' } }
    const controller = new AgentPresetSeatController({ ...developerTools(), remote: { agentPresets: { select } } } as never, () => current)
    const first = controller.select('minimal')
    const settings = controller.syncBlankSession(current.id, 'cordis')
    current = { ...current, id: brandString<SessionId>('replacement') }
    reply.resolve({ ok: true, value: 'minimal' })
    await Promise.all([first, settings])
    await controller.apply()
    expect(select).toHaveBeenCalledExactlyOnceWith(brandString<SessionId>('first'), 'minimal')
  })

  it('does not capture a non-blank Session', () => {
    const controller = new AgentPresetSeatController({ ...developerTools() } as never, () => ({
      id: brandString<SessionId>('started'), blank: false,
    }))

    expect(controller.blankSessionId()).toBeUndefined()
  })

  it('does not retarget a different blank Session after a Settings write', async () => {
    const select = vi.fn(() => Promise.resolve({ ok: true as const, value: 'minimal' }))
    let current = {
      id: brandString<SessionId>('first'), blank: true, projectionValues: { agentPreset: 'standard' },
    }
    const controller = new AgentPresetSeatController({
      ...developerTools(),
      remote: { agentPresets: { select } },
    } as never, () => current)
    const captured = controller.blankSessionId()
    if (captured === undefined) throw new Error('expected a blank Session')
    current = {
      id: brandString<SessionId>('second'), blank: true, projectionValues: { agentPreset: 'standard' },
    }

    await controller.syncBlankSession(captured, 'minimal')

    expect(select).not.toHaveBeenCalled()
  })

  it('uses the deployment default without a Session and clears it for an uncomposed Session', async () => {
    const state: { current?: { id: SessionId; blank: boolean } } = {}
    const controller = new AgentPresetSeatController({
      ...developerTools(),
      remote: {
        agentPresets: {
          list: () => Promise.resolve(ROSTER_ONE),
        },
      },
    } as never, () => state.current)

    await controller.load()
    await controller.apply()
    expect(controller.store.getSnapshot().current).toBe('standard')

    state.current = { id: brandString<SessionId>('uncomposed'), blank: true }
    await controller.apply()
    expect(controller.store.getSnapshot().current).toBe('')
  })

  it.each(['returned', 'thrown'] as const)('restores an uncomposed Session after a %s selection failure', async (failure) => {
    const select = () => failure === 'thrown'
      // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- exercise a transport rejection with a non-Error reason.
      ? Promise.reject('selection rejected')
      : Promise.resolve({ ok: false as const, error: new RemoteError('gateway/internal', 'selection rejected', {}) })
    const controller = new AgentPresetSeatController({
      ...developerTools(),
      remote: { agentPresets: {
        select,
        composed: () => Promise.resolve({ ok: true, value: null }),
        list: () => Promise.resolve({ ok: true, value: { presets: [{ id: 'standard', isDefault: true }] } }),
      } },
    } as never, () => ({ id: brandString<SessionId>('uncomposed'), blank: true }))

    await controller.select('minimal')

    expect(controller.store.getSnapshot()).toMatchObject({
      busy: false, current: '', error: { preset: { id: 'minimal' }, reason: 'selection rejected' },
    })
    controller.dismissRefusal(controller.store.getSnapshot().error)
    await controller.load()
    expect(controller.store.getSnapshot()).toMatchObject({ current: '', error: null })
  })

  it('keeps the bare cause of a mount failure, not the frame that names the preset again', async () => {
    const reason = 'failed to import loader entry ctx (@deepseek-ai/dsh-gone): Cannot find package'
    const controller = new AgentPresetSeatController({
      ...developerTools(),
      remote: {
        agentPresets: {
          list: () => Promise.resolve({ ok: false as const, error: new RemoteError('gateway/internal', 'roster unavailable', {}) }),
          select: () => Promise.resolve({
            ok: false as const,
            error: new RemoteError(
              'agent-preset/invalid',
              `agent-presets: preset "broken" failed to mount: ${reason}`,
              { agentPreset: 'broken', reason },
            ),
          }),
        },
      },
    } as never, () => ({ id: brandString<SessionId>('uncomposed'), blank: true }))

    // The surface reporting this names the preset itself, so carrying the
    // roster's own "preset X failed to mount" frame would say it twice.
    expect(await controller.select('broken')).toEqual({ kind: 'refused', reason })
    const first = controller.store.getSnapshot().error
    expect(first).toEqual({ preset: { id: 'broken' }, reason })
    await controller.select('broken')
    const second = controller.store.getSnapshot().error
    expect(second).toEqual(first)
    expect(second).not.toBe(first)
    await controller.load()
    expect(controller.store.getSnapshot().error).toBe(second)
    controller.dismissRefusal(first)
    expect(controller.store.getSnapshot().error).toBe(second)
    controller.dismissRefusal(second)
    expect(controller.store.getSnapshot().error).toBe(reason)
  })
})

describe('AgentPresetSeatController on a started Session', () => {
  type StartedView = { id: SessionId; blank: false; projectionValues: { agentPreset?: string | null; agentPresetSelectable?: boolean } }
  const imported: StartedView = { id: brandString<SessionId>('imported'), blank: false, projectionValues: { agentPreset: null, agentPresetSelectable: true } }

  type ComposedReply = { ok: true; value: string | null } | { ok: false; error: RemoteError }

  function seatOver(current: () => StartedView | undefined, composed: () => Promise<ComposedReply>) {
    const select = vi.fn((_id: SessionId, preset: string) => Promise.resolve({ ok: true as const, value: preset }))
    const controller = new AgentPresetSeatController({
      ...developerTools(),
      remote: { agentPresets: { select, composed, list: () => Promise.resolve(ROSTER_MOVED) } },
    } as never, current)
    return { controller, select }
  }

  it('shows the composed preset rather than the default while the log records none', async () => {
    const { controller } = seatOver(() => imported, () => Promise.resolve({ ok: true, value: 'standard' }))

    await controller.load()

    // ROSTER_MOVED names `minimal` the default; the Agent was composed before that change.
    expect(controller.store.getSnapshot().current).toBe('standard')
  })

  it('selects without staging, and keeps the pick shown until the log records it', async () => {
    let current: StartedView | undefined = imported
    const { controller, select } = seatOver(() => current, () => Promise.resolve({ ok: true, value: 'minimal' }))
    await controller.load()

    await expect(controller.select('standard')).resolves.toEqual({ kind: 'applied' })
    expect(select).toHaveBeenCalledExactlyOnceWith(imported.id, 'standard')
    await expect(controller.apply()).resolves.toEqual({ kind: 'unchanged' })
    expect(controller.store.getSnapshot().current).toBe('standard')

    // Nothing was staged, so a Session-less chip shows the default (`minimal`) next.
    current = undefined
    await controller.apply()
    expect(controller.store.getSnapshot().current).toBe('minimal')
    expect(select).toHaveBeenCalledOnce()
  })

  it('publishes only the newest of two overlapping roster reads', async () => {
    const replies = [Promise.withResolvers<ComposedReply>(), Promise.withResolvers<ComposedReply>()]
    let reads = 0
    const { controller } = seatOver(() => imported, () => replies[reads++]!.promise)
    const first = controller.load()
    await vi.waitFor(() => { expect(reads).toBe(1) })
    const second = controller.load()
    await vi.waitFor(() => { expect(reads).toBe(2) })

    replies[1]!.resolve({ ok: true, value: 'minimal' })
    await second
    replies[0]!.resolve({ ok: true, value: 'standard' })
    await first

    expect(controller.store.getSnapshot().current).toBe('minimal')
  })

  it('leaves a repeated pick and a Session whose preset is fixed unchanged', async () => {
    let current: StartedView = imported
    const { controller, select } = seatOver(() => current, () => Promise.resolve({ ok: true, value: 'standard' }))
    await controller.load()

    await expect(controller.select('standard')).resolves.toEqual({ kind: 'unchanged' })
    current = { ...imported, projectionValues: { agentPreset: 'standard', agentPresetSelectable: false } }
    await expect(controller.select('minimal')).resolves.toEqual({ kind: 'unchanged' })
    expect(select).not.toHaveBeenCalled()
  })

  it('never hands the next session\'s stage to a started Session', async () => {
    const view: { current: StartedView | undefined } = { current: undefined }
    const { controller, select } = seatOver(() => view.current, () => Promise.resolve({ ok: true, value: 'standard' }))
    await expect(controller.select('minimal')).resolves.toEqual({ kind: 'staged' })

    view.current = imported
    await expect(controller.apply()).resolves.toEqual({ kind: 'unchanged' })

    expect(select).not.toHaveBeenCalled()
  })

  it.each([
    { name: 'answers that no preset composes the Agent', composed: () => Promise.resolve({ ok: true as const, value: null }) },
    { name: 'refuses the read', composed: () => Promise.resolve({ ok: false as const, error: new RemoteError('gateway/internal', 'read refused', {}) }) },
    { name: 'is unreachable', composed: () => Promise.reject(new Error('connection lost')) },
  ])('shows no preset when the Host $name', async ({ composed }) => {
    const { controller } = seatOver(() => imported, composed)

    await controller.load()

    expect(controller.store.getSnapshot()).toMatchObject({ current: '', error: null })
  })

  it('restores the composed preset after a refused selection', async () => {
    const controller = new AgentPresetSeatController({
      ...developerTools(),
      remote: { agentPresets: {
        select: () => Promise.resolve({ ok: false as const, error: new RemoteError('agent-preset/locked', 'This session has already started', {
          sessionId: imported.id, agentPreset: 'minimal',
        }) }),
        composed: () => Promise.resolve({ ok: true, value: 'standard' }),
        list: () => Promise.resolve(ROSTER_MOVED),
      } },
    } as never, () => imported)
    await controller.load()

    await expect(controller.select('minimal')).resolves.toEqual({ kind: 'refused', reason: 'This session has already started' })

    expect(controller.store.getSnapshot()).toMatchObject({ current: 'standard', busy: false, error: { preset: { id: 'minimal' } } })
  })

  it('keeps a refusal that arrives while a reload waits for the composed preset', async () => {
    const reply = Promise.withResolvers<ComposedReply>()
    let reads = 0
    const controller = new AgentPresetSeatController({
      ...developerTools(),
      remote: { agentPresets: {
        select: () => Promise.resolve({ ok: false as const, error: new RemoteError('agent-preset/locked', 'This session has already started', {
          sessionId: imported.id, agentPreset: 'minimal',
        }) }),
        composed: () => (reads++ === 0 ? Promise.resolve({ ok: true as const, value: 'standard' }) : reply.promise),
        list: () => Promise.resolve(ROSTER_MOVED),
      } },
    } as never, () => imported)
    await controller.load()
    // A settings update or a reconnect reloads every chip; this reload waits for the composed preset.
    const reload = controller.load()
    await vi.waitFor(() => { expect(reads).toBe(2) })

    await controller.select('minimal')
    const refusal = controller.store.getSnapshot().error
    expect(controller.store.getSnapshot()).toMatchObject({ current: 'standard', error: { preset: { id: 'minimal' } } })
    reply.resolve({ ok: true, value: 'standard' })
    await reload

    expect(controller.store.getSnapshot().error).toBe(refusal)
  })
})

describe('AgentPresetSeatController apply outcomes', () => {
  type SessionView = { id: SessionId; blank: boolean; projectionValues?: { agentPreset?: string } }
  type SelectReply = { ok: true; value: string } | { ok: false; error: RemoteError }
  const blankStandard: SessionView = { id: brandString<SessionId>('blank'), blank: true, projectionValues: { agentPreset: 'standard' } }

  function seatOver(current: () => SessionView | undefined, reply?: (preset: string) => Promise<SelectReply>) {
    const select = vi.fn((_id: SessionId, preset: string) => reply?.(preset) ?? Promise.resolve({ ok: true as const, value: preset }))
    const controller = new AgentPresetSeatController({ ...developerTools(), remote: { agentPresets: { select } } } as never, current)
    return { controller, select }
  }

  it('stages a pick while no Session is current', async () => {
    const { controller, select } = seatOver(() => undefined)
    await expect(controller.select('minimal')).resolves.toEqual({ kind: 'staged' })
    expect(controller.store.getSnapshot().current).toBe('minimal')
    expect(select).not.toHaveBeenCalled()
  })

  it('reports a display synchronization without a stage as unchanged', async () => {
    const { controller, select } = seatOver(() => blankStandard)
    await expect(controller.apply()).resolves.toEqual({ kind: 'unchanged' })
    expect(controller.store.getSnapshot().current).toBe('standard')
    expect(select).not.toHaveBeenCalled()
  })

  it.each([
    { name: 'a started Session', session: { ...blankStandard, blank: false }, pick: 'minimal' },
    { name: 'a Session already using the pick', session: blankStandard, pick: 'standard' },
  ])('leaves $name unchanged and drops the stage', async ({ session, pick }) => {
    let current: SessionView = session
    const { controller, select } = seatOver(() => current)
    await expect(controller.select(pick)).resolves.toEqual({ kind: 'unchanged' })
    current = { ...blankStandard, id: brandString<SessionId>('next') }
    await expect(controller.apply()).resolves.toEqual({ kind: 'unchanged' })
    expect(select).not.toHaveBeenCalled()
  })

  it('is applied only when the Host commits the staged preset', async () => {
    const { controller, select } = seatOver(() => blankStandard)
    await expect(controller.select('minimal')).resolves.toEqual({ kind: 'applied' })
    expect(select).toHaveBeenCalledExactlyOnceWith(brandString<SessionId>('blank'), 'minimal')
    expect(controller.store.getSnapshot()).toMatchObject({ current: 'minimal', busy: false, error: null })
  })

  it('is unchanged when the Host settles on another preset', async () => {
    const { controller } = seatOver(() => blankStandard, () => Promise.resolve({ ok: true, value: 'standard' }))
    await expect(controller.select('minimal')).resolves.toEqual({ kind: 'unchanged' })
    expect(controller.store.getSnapshot()).toMatchObject({ current: 'standard', busy: false, error: null })
  })

  it('leaves picks and applies made while a selection is pending unchanged', async () => {
    const reply = Promise.withResolvers<SelectReply>()
    const { controller, select } = seatOver(() => blankStandard, () => reply.promise)
    const first = controller.select('minimal')
    await expect(controller.select('cordis')).resolves.toEqual({ kind: 'unchanged' })
    await expect(controller.apply()).resolves.toEqual({ kind: 'unchanged' })
    expect(controller.store.getSnapshot()).toMatchObject({ current: 'minimal', busy: true })
    reply.resolve({ ok: true, value: 'minimal' })
    await expect(first).resolves.toEqual({ kind: 'applied' })
    expect(select).toHaveBeenCalledOnce()
  })

  it.each([
    {
      name: 'a Host refusal with a cause',
      reply: () => Promise.resolve({ ok: false as const, error: new RemoteError(
        'agent-preset/invalid', 'agent-presets: preset "minimal" failed to mount: gone', { agentPreset: 'minimal', reason: 'gone' },
      ) }),
      reason: 'gone',
    },
    {
      name: 'a Host refusal without a cause',
      reply: () => Promise.resolve({ ok: false as const, error: new RemoteError('gateway/internal', 'selection refused', {}) }),
      reason: 'selection refused',
    },
    { name: 'a transport exception', reply: () => Promise.reject(new Error('connection lost')), reason: 'connection lost' },
  ])('is refused with the bare reason of $name', async ({ reply, reason }) => {
    const { controller } = seatOver(() => blankStandard, reply)
    await expect(controller.select('minimal')).resolves.toEqual({ kind: 'refused', reason })
    expect(controller.store.getSnapshot()).toMatchObject({
      current: 'standard', busy: false, error: { preset: { id: 'minimal' }, reason },
    })
  })
})
