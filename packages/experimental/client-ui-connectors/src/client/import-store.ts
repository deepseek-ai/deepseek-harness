/** The import dialog's state: the scan of other tools' configuration files, and the outcomes of an import. */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ImportPick, ImportResult, ImportSource } from '../types.ts'
import type { CustomServersState } from './custom-servers-store.ts'

/** The source files of one scan, offered for an import. */
export interface ImportPreview {
  readonly phase: 'preview'
  /** The number of the scan that read `sources`; every scan has another one. */
  readonly scan: number
  readonly sources: readonly ImportSource[]
  /** Whether this list replaced a preview whose picks the Host skipped, all of them, because they no longer matched. */
  readonly stale: boolean
  readonly importing: boolean
  /** The message of the latest import request the Host refused. */
  readonly failure: string | undefined
}

/**
 * What the open import dialog shows. `failed` keeps the `stale` its scan would have given the preview, and a retry
 * scans with it; `done` holds the scanned sources with the outcome of each picked item, of which at least one was not
 * imported.
 */
export type OpenImportState =
  | { readonly phase: 'scanning' }
  | { readonly phase: 'failed'; readonly message: string; readonly stale: boolean }
  | ImportPreview
  | { readonly phase: 'done'; readonly sources: readonly ImportSource[]; readonly results: readonly ImportResult[] }

/** The import dialog's state; `closed` shows no dialog. */
export type ImportState = { readonly phase: 'closed' } | OpenImportState

/** The face the import action injects. */
export interface ImportServersFace {
  /** The custom servers section's state and the dialog's state, bound by the renderer as useCustomServers and useImports. */
  hooks: { customServers: SnapshotStore<CustomServersState>; imports: SnapshotStore<ImportState> }
  /** Open the dialog and scan, unless the dialog is open. */
  openImport: () => void
  /** Scan again after a scan that failed. */
  retryScan: () => void
  /** Import the picked items of the preview, unless an import runs. */
  importPicked: (picks: readonly ImportPick[]) => void
  /** Close the dialog, unless an import runs. */
  closeImport: () => void
}

/**
 * Scans the configuration files through `connectors.scanImports` when the dialog opens, and imports the picked items
 * through `connectors.importServers`. A scan the dialog no longer waits for publishes nothing. An import whose picks
 * the Host skipped, all of them, scans again, because the preview no longer matches what the Host reads. An import that
 * wrote every pick closes the dialog; any other import shows the outcome of each pick. The Host sends the server list
 * again after the import's writes, so the custom servers section shows them without a separate read.
 */
export class ImportServersController {
  /** The dialog's state. */
  readonly store: SnapshotStore<ImportState> = createSnapshotStore<ImportState>({ phase: 'closed' })
  private scans = 0
  private disposed = false

  /** @param ctx - the browser context with the `connectors` Remote. */
  constructor(private readonly ctx: ClientContext) {}

  /** Stop publishing late settlements. */
  dispose(): void {
    this.disposed = true
  }

  /**
   * Bind the dialog's actions.
   * @param customServers - the custom servers section's state, which says whether the profile can keep custom servers.
   * @returns the face the import action injects.
   */
  face(customServers: SnapshotStore<CustomServersState>): ImportServersFace {
    return {
      hooks: { customServers, imports: this.store },
      openImport: () => { if (this.store.getSnapshot().phase === 'closed') void this.scan(false) },
      retryScan: () => {
        const state = this.store.getSnapshot()
        if (state.phase === 'failed') void this.scan(state.stale)
      },
      importPicked: (picks) => {
        const state = this.store.getSnapshot()
        if (state.phase === 'preview' && !state.importing) void this.import(state, picks)
      },
      closeImport: () => {
        const state = this.store.getSnapshot()
        // The Host cannot stop an import, and its outcomes show only here.
        if (state.phase === 'preview' && state.importing) return
        this.scans += 1
        this.store.set({ phase: 'closed' })
        if (state.phase === 'done') this.selectImported(state.sources, state.results)
      },
    }
  }

  private async scan(stale: boolean): Promise<void> {
    const scan = ++this.scans
    this.store.set({ phase: 'scanning' })
    const answer = await this.ctx.remote.connectors.scanImports()
    if (this.disposed || scan !== this.scans) return
    this.store.set(answer.ok
      ? { phase: 'preview', scan, sources: answer.value, stale, importing: false, failure: undefined }
      : { phase: 'failed', message: answer.error.message, stale })
  }

  private async import(preview: ImportPreview, picks: readonly ImportPick[]): Promise<void> {
    const running: ImportPreview = { ...preview, stale: false, importing: true, failure: undefined }
    this.store.set(running)
    const answer = await this.ctx.remote.connectors.importServers(picks)
    if (this.disposed) return
    if (!answer.ok) {
      this.store.set({ ...running, importing: false, failure: answer.error.message })
      return
    }
    if (answer.value.every(result => result.status === 'skipped')) {
      await this.scan(true)
      return
    }
    const complete = answer.value.every(result => result.status === 'imported')
    this.store.set(complete
      ? { phase: 'closed' }
      : { phase: 'done', sources: preview.sources, results: answer.value })
    if (complete) this.selectImported(preview.sources, answer.value)
  }

  /** Select the first successful server after the import dialog closes. */
  private selectImported(sources: readonly ImportSource[], results: readonly ImportResult[]): void {
    const imported = results.find(result => result.status === 'imported')
    const item = sources.flatMap(source => source.state === 'read' ? source.servers : []).find(server => server.id === imported?.id)
    if (item !== undefined) this.ctx.pluginNavigation.openSection('connectors', `server:mcp-server-${item.name}`)
  }
}
