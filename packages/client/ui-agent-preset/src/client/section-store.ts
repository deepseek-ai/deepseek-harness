/** Preset roster, the new-task default and the read-only composition viewer for the settings section. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { AgentPresetRow } from '@deepseek-ai/dsh-agent-preset-registry/types'
import { AGENT_PRESET_SETTINGS_NS, chatSettings, visibleModes, writeDefaultPreset } from './settings-store.ts'

/** The read-only composition viewer over one preset. */
export interface PresetView {
  /** The preset being read. */
  id: string
  /** Display name the preset published, or its id. */
  title: string
  /** The declared child plugin list as YAML. */
  content: string
}
/** Settings page state. */
export interface AgentPresetSectionState {
  status: 'idle' | 'loading' | 'ready' | 'error'
  error: string | null
  saving: boolean
  rows: readonly AgentPresetRow[]
  /** Effective visibility, absent when the roster contains no built-in Chat mode. */
  chatEnabled?: boolean | undefined
  chatWritable?: boolean
  /** Undefined when the deployment has no optional Legacy mode. */
  legacyEnabled?: boolean | undefined
  /** Stored selections controlled by the deployment's switch. */
  legacyIds?: readonly string[] | undefined
  /** Revision seen before reading the offered modes and their effective default. */
  settingsRevision?: number | undefined
  /** The open viewer, or null. */
  view: PresetView | null
}
const INITIAL: AgentPresetSectionState = { status: 'idle', error: null, saving: false, rows: [], view: null }
const message = (error: unknown): string => error instanceof Error ? error.message : String(error)

/** Loads the roster, writes the default, and reads one composition at a time. */
export class AgentPresetSectionController {
  /** Observable roster, selection and viewer state. */
  readonly store: SnapshotStore<AgentPresetSectionState> = createSnapshotStore(INITIAL)
  private loading: Promise<void> | undefined
  private generation = 0
  private viewRequest = 0
  constructor(private readonly ctx: Context) {}

  private set(patch: Partial<AgentPresetSectionState>): void { this.store.set({ ...this.store.getSnapshot(), ...patch }) }

  /** Refresh the roster. Concurrent reads share one request unless new settings invalidate it.
   * @param invalidate Require a read that starts after this settings change.
   * @returns Once the newest roster read settles.
   */
  load(invalidate = false): Promise<void> {
    if (this.loading !== undefined) {
      if (invalidate) this.generation++
      return this.loading
    }
    this.loading = Promise.resolve().then(() => this.readRoster())
    this.set({ status: 'loading' })
    return this.loading
  }

  private async readRoster(): Promise<void> {
    try {
      let generation: number
      do {
        generation = this.generation
        const settingsRevision = this.ctx.configForms.get(AGENT_PRESET_SETTINGS_NS).getSnapshot().revision
        let next: Partial<AgentPresetSectionState>
        try {
          const result = await this.ctx.remote.agentPresets.list()
          if (!result.ok) throw new Error(result.error.message)
          const { presets, legacyEnabled, legacyIds } = result.value
          next = { status: 'ready', error: null, ...visibleModes(this.ctx, presets), legacyEnabled, legacyIds, settingsRevision }
        } catch (error) {
          next = { status: 'error', error: message(error) }
        }
        if (generation === this.generation) this.set(next)
      } while (generation !== this.generation)
    } finally { this.loading = undefined }
  }

  /** Open one preset's declared composition in the viewer.
   * @param id Preset to read.
   * @returns Once the read settles; a current failure lands in `error`, while a read superseded by close or another read is ignored.
   */
  async view(id: string): Promise<void> {
    const request = ++this.viewRequest
    this.set({ error: null, view: null })
    try {
      const result = await this.ctx.remote.agentPresets.read(id)
      if (request !== this.viewRequest) return
      if (!result.ok) throw new Error(result.error.message)
      const { name, content } = result.value
      this.set({ view: { id, title: name ?? id, content } })
    } catch (error) { if (request === this.viewRequest) this.set({ error: message(error) }) }
  }
  /** Close the viewer. */
  closeView(): void { this.viewRequest++; this.set({ view: null }) }

  private currentSettings() {
    const state = this.store.getSnapshot()
    const settings = this.ctx.configForms.get<{ selectedDefault?: string }>(AGENT_PRESET_SETTINGS_NS).getSnapshot()
    if (state.status !== 'ready' || settings.status !== 'ready' || !settings.writable
      || settings.revision === undefined || settings.revision !== state.settingsRevision) return undefined
    return settings
  }

  /** Set the default and synchronize the current blank task when supplied.
   * @param id Selected default.
   * @param sync Blank-session synchronization callback.
   * @returns Once saved and refreshed.
   */
  async makeDefault(id: string, sync?: (id: string) => Promise<string | undefined>): Promise<void> {
    const settings = this.currentSettings()
    if (!settings) return
    await this.save(async () => {
      // A previous version could save Chat as the default before the UI preference existed.
      if (this.store.getSnapshot().chatEnabled && settings.value?.selectedDefault === 'chat'
        && chatSettings(this.ctx).getSnapshot().value?.chatEnabled === undefined) {
        const error = await this.writeChat(true)
        if (error) return error
      }
      return writeDefaultPreset(this.ctx, id, settings.revision)
    }, sync)
  }

  /** Set the UI preference without changing a default or a started session.
   * @param enabled Whether to offer Chat.
   * @param sync Synchronize a blank Chat task when hiding Chat.
   * @returns Once the preference and roster settle.
   */
  async setChat(enabled: boolean, sync?: (id: string) => Promise<string | undefined>): Promise<void> {
    const state = this.store.getSnapshot()
    if (state.status !== 'ready' || !state.chatWritable || state.chatEnabled === enabled
      || state.rows.some(row => row.id === 'chat' && row.isDefault)) return
    await this.save(() => this.writeChat(enabled), sync)
  }

  private async writeChat(enabled: boolean): Promise<string | undefined> {
    const form = chatSettings(this.ctx)
    const saved = await form.set('chatEnabled', enabled)
    // Opening a conversation can save the same preference while this form is open.
    if (!saved && form.getSnapshot().value?.chatEnabled !== enabled) return this.ctx.locale.bind('settings.agentPreset')('chatSaveError')
    return undefined
  }

  /** Change Legacy availability without restoring a previous default on enable.
   * @param enabled Whether to offer Legacy for new tasks.
   * @param sync Synchronize a blank Legacy task after disabling it.
   * @returns Once the Host confirms the setting and the roster refreshes.
   */
  async setLegacy(enabled: boolean, sync?: (id: string) => Promise<string | undefined>): Promise<void> {
    const state = this.store.getSnapshot()
    const settings = this.currentSettings()
    if (!settings || state.legacyEnabled === undefined || state.legacyEnabled === enabled) return
    const current = state.rows.find(row => row.isDefault)?.id
    const patch: { legacyEnabled: boolean; selectedDefault?: string } = { legacyEnabled: enabled }
    if (enabled && current !== undefined) patch.selectedDefault = current
    await this.save(async () => {
      const response = await this.ctx.remote.settings.update(AGENT_PRESET_SETTINGS_NS, patch, settings.revision)
      if (!response.ok) return this.ctx.locale.bind('settings.agentPreset')('legacySaveError')
      return undefined
    }, sync)
  }

  private async save(write: () => Promise<string | undefined>, sync?: (id: string) => Promise<string | undefined>): Promise<void> {
    if (this.store.getSnapshot().saving) return
    this.set({ saving: true, error: null })
    try {
      const error = await write()
      await this.load(true)
      if (error !== undefined) throw new Error(error)
      const refreshed = this.store.getSnapshot()
      if (refreshed.status !== 'ready') return
      const selected = refreshed.rows.find(row => row.isDefault)
      if (selected !== undefined) {
        const error = await sync?.(selected.id)
        if (error !== undefined) throw new Error(error)
      }
    } catch (error) { this.set({ error: message(error) }) }
    finally {
      this.set({ saving: false })
    }
  }
}
