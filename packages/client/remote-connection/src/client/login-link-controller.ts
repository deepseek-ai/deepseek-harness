/** In-memory login link and clipboard outcomes, independent of the QR invitation. */
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { TypertClientRemote } from '@deepseek-ai/dsh-typert-protocol'

/** Link readiness and clipboard feedback; credentials must never be persisted or logged. */
export interface LoginLinkState {
  /** Current browser origin shown while the Host has not confirmed access. */
  pageOrigin: string
  /** Tokenized address displayed by the settings panel and used for explicit clipboard writes. */
  url: string | null
  /** A ready link or an authenticated clean-address fallback can be copied. */
  phase: 'unverified' | 'loading' | 'ready' | 'copying' | 'error'
  /** Whether the credential warning is enabled for the current Remote connection settings visit. */
  copied: boolean
  /** Transient clipboard outcome presented by the shell overlay. */
  notice: 'linkCopied' | 'copyFailed' | null
  /** Identity of the latest notice; older toast completion cannot dismiss it. */
  sequence: number
}

/** Link actions and private state bound by the slot renderer. */
export interface LoginLinkFace {
  /** Copy the credential link or clean access address without changing a QR invitation. */
  copyLink: () => void
  /** Retry a failed login-link read. */
  reloadLink: () => void
  /** Retire the specified clipboard notice. */
  dismissCopyNotice: (sequence: number) => void
  /** Shared source for the settings panel and the longer-lived shell toast. */
  hooks: { loginLink: SnapshotStore<LoginLinkState> }
}

/** Owns credential reads and clipboard writes; disposal drains them and discards late results. */
export class LoginLinkController {
  /** In-memory credential and feedback, cleared when the plugin unloads. */
  readonly store: SnapshotStore<LoginLinkState>
  private live = true
  private loading: Promise<void> | undefined
  private copying: Promise<void> | undefined
  private visit: symbol | undefined
  private readLifetime = new AbortController()
  private clipboardGeneration = 0
  private readonly pending = new Set<Promise<void>>()

  /**
   * @param remote - owner-authenticated login-link reader.
   * @param write - clipboard writer returning true only after a successful write.
   * @param accessAddress - current clean address, or null before an address has been read.
   * @param canCopyCredential - whether the current deployment permits reading a credential link.
   * @param pageOrigin - current document origin without credentials, path, query or fragment.
   * @param checkSession - check current access to the application root with the browser’s Cookie.
   */
  constructor(
    private readonly remote: Pick<TypertClientRemote['remoteConnection'], 'loginUrl'>,
    private readonly write: (text: string) => Promise<boolean>,
    private readonly accessAddress: () => string | null,
    private readonly canCopyCredential: () => boolean,
    pageOrigin: string,
    private readonly checkSession: (signal: AbortSignal) => Promise<boolean>,
  ) {
    this.store = createSnapshotStore<LoginLinkState>({ pageOrigin, url: null, phase: 'unverified', copied: false, notice: null, sequence: 0 })
  }

  /**
   * Bind stable actions and the shared feedback source.
   * @returns settings and shell-overlay injection values.
   */
  inject(): LoginLinkFace {
    return {
      copyLink: () => { void this.copy() },
      reloadLink: () => { void this.load() },
      dismissCopyNotice: (sequence) => {
        if (this.store.getSnapshot().sequence === sequence) this.store.update((state) => { state.notice = null })
      },
      hooks: { loginLink: this.store },
    }
  }

  /**
   * Read the login link before a copy gesture so HTTP clipboard fallback keeps user activation.
   * @returns after the read settles; duplicate reads share it, and a refresh waits for a clipboard write.
   */
  load(): Promise<void> {
    if (this.visit === undefined) return Promise.resolve()
    if (this.copying !== undefined && this.store.getSnapshot().phase === 'copying') {
      const { signal } = this.readLifetime
      return this.track(this.copying.then(() => { if (!signal.aborted) return this.load() }))
    }
    return this.startRead(false)
  }

  /**
   * Allow reads for the open settings page while its connection is established.
   * @param active - whether the current visit has a live connection.
   */
  setActive(active: boolean): void {
    if (active) {
      if (this.live) this.visit ??= Symbol()
      return
    }
    this.visit = undefined
    this.invalidate()
  }

  /**
   * Capture an access check before sending a settings request.
   * The callback has no effect once the visit or connection ends.
   * @returns A callback that withdraws the link and verifies access, or undefined while inactive.
   */
  captureAccessCheck(): (() => Promise<void>) | undefined {
    const visit = this.visit
    if (visit === undefined) return undefined
    return () => {
      if (this.visit !== visit) return Promise.resolve()
      this.invalidate()
      return this.visit === visit ? this.startRead(true) : Promise.resolve()
    }
  }

  /** Discard a superseded deployment or session, including its pending clipboard feedback. */
  invalidate(): void {
    this.clipboardGeneration += 1
    this.clear(false)
  }

  /** Discard the visit’s credential while allowing its clipboard operation to report to the shell. */
  leave(): void {
    this.visit = undefined
    this.clear(true)
  }

  private clear(keepNotice: boolean): void {
    this.readLifetime.abort()
    this.readLifetime = new AbortController()
    this.loading = undefined
    this.store.update((state) => {
      state.url = null
      state.copied = false
      state.phase = 'unverified'
      if (!keepNotice) state.notice = null
    })
  }

  private startRead(checkFirst: boolean): Promise<void> {
    if (this.loading !== undefined) return this.loading
    const { signal } = this.readLifetime
    const previousUrl = this.store.getSnapshot().url
    const completion = Promise.withResolvers<void>()
    const pending = this.track(completion.promise.finally(() => {
      if (!signal.aborted) this.loading = undefined
    }))
    this.loading = pending
    this.store.update((state) => { state.phase = 'loading'; state.url = null; state.notice = null })
    void this.read(previousUrl, signal, checkFirst).then(completion.resolve, completion.reject)
    return pending
  }

  /**
   * Copy the cached credential or current clean address directly from the user's gesture.
   * @returns after clipboard completion; overlapping gestures share the write, and failures remain retryable.
   */
  copy(): Promise<void> {
    if (this.visit === undefined) return Promise.resolve()
    if (this.copying !== undefined) return this.copying
    const state = this.store.getSnapshot()
    if (state.phase !== 'ready' && state.phase !== 'error') return Promise.resolve()
    const credentialUrl = this.canCopyCredential() ? state.url : null
    const url = credentialUrl ?? this.accessAddress()
    if (url === null) return Promise.resolve()
    const generation = this.clipboardGeneration
    const { signal } = this.readLifetime
    const completion = Promise.withResolvers<void>()
    this.copying = this.track(completion.promise.finally(() => { this.copying = undefined }))
    this.store.update((state) => { state.phase = 'copying'; state.notice = null })
    void this.writeLink(url, credentialUrl !== null, generation, signal).then(completion.resolve, completion.reject)
    return this.copying
  }

  /**
   * Discard the credential, stop new work, and ignore late results.
   * @returns after all admitted reads, clipboard writes, and queued refreshes settle.
   */
  async dispose(): Promise<void> {
    this.live = false
    this.setActive(false)
    await Promise.all(this.pending)
  }

  private track(operation: Promise<void>): Promise<void> {
    this.pending.add(operation)
    void operation.finally(() => { this.pending.delete(operation) })
    return operation
  }

  private async writeLink(url: string, credential: boolean, generation: number, visit: AbortSignal): Promise<void> {
    if (visit.aborted) return
    let copied: boolean
    try { copied = await this.write(url) } catch (_clipboardFailure) { copied = false }
    if (this.clipboardGeneration !== generation) return
    this.store.update((state) => {
      if (!visit.aborted) {
        state.phase = 'ready'
        state.copied ||= copied && credential && state.url === url
      }
      state.notice = copied ? 'linkCopied' : 'copyFailed'
      state.sequence += 1
    })
  }

  private async read(previousUrl: string | null, signal: AbortSignal, checkFirst: boolean): Promise<void> {
    if (!this.current(signal)) return
    const credential = this.canCopyCredential()
    if ((checkFirst || !credential) && !await this.verify(signal)) return
    if (this.copying !== undefined) await this.copying
    if (!this.current(signal)) return
    let url: string | null = null
    if (credential) {
      let result: Awaited<ReturnType<typeof this.remote.loginUrl>> | undefined
      try { result = await this.remote.loginUrl() } catch (_requestFailure) {
        // A transport failure also requires a fresh session check before enabling copy.
      }
      if (result?.ok) url = result.value
      if (!this.current(signal) || (url === null && !await this.verify(signal))) return
    }
    if (!this.current(signal)) return
    this.store.update((state) => {
      state.url = url
      state.phase = url === null && credential ? 'error' : 'ready'
      if (url !== previousUrl) state.copied = false
    })
  }

  private current(signal: AbortSignal): boolean { return this.readLifetime.signal === signal }

  private async verify(signal: AbortSignal): Promise<boolean> {
    let allowed: boolean
    try { allowed = await this.checkSession(signal) } catch (_requestFailure) { allowed = false }
    if (signal.aborted) return false
    if (!allowed) this.invalidate()
    return allowed
  }
}
