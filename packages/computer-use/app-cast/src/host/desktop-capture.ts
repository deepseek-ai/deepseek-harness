/** Desktop capture helper and its GPU receive channels. */
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-cua'
import type {} from '@deepseek-ai/dsh-frame-forwarding'
import type {} from '@deepseek-ai/dsh-subprocess'
import { startCompanion } from './companion.ts'
import { AppCastError, failureOf } from './failure.ts'
import { Helper, type HelperProcess } from './helper.ts'
import { HelperError, startResultSchema } from './protocol.ts'
import type { Config } from '../config.ts'
import type { AppCastId, AppCastMedia, AppCastWindow } from '../types.ts'

interface Display {
  ready(media: AppCastMedia, window: Omit<AppCastWindow, 'appName'>): void
  /** Only the document stream supplies layout dimensions. The animator positions its own panel. */
  resize?(width: number, height: number): void
  ended(): void
}

interface Producer {
  helper: Helper
  display: Display
  fail(error: Error): void
}

/** Multiplexes window captures over one native Desktop helper. */
export class DesktopCapture {
  private helper: Helper | undefined
  private closing: Promise<void> | undefined
  private users = 0
  private readonly producers = new Map<AppCastId, Producer>()

  /**
   * @param ctx Host owning the helper.
   * @param config Capture limits and timeouts.
   * @param packageRoot Package directory that holds `native/bin`.
   */
  constructor(private readonly ctx: Context, private readonly config: Config, private readonly packageRoot: string) {}

  /** Require the GPU transport before a viewer observes window accesses.
   * @returns Completion after checking Desktop support.
   */
  async check(): Promise<void> {
    const frames = this.ctx.get('frameForwarding')
    if (!frames || !(await frames.capabilities()).supported) {
      throw new AppCastError('capture-unavailable', 'Application casting requires Desktop GPU frame forwarding.')
    }
  }

  /** Resolve an accessed window before reserving a preview or GPU channel.
   * @param windowId CUA operation target.
   * @param signal Admission lifetime.
   * @returns Its presentation window, or null for a transient without an identifiable document.
   */
  async resolveWindow(windowId: string, signal: AbortSignal): Promise<string | null> {
    this.users++
    try {
      const helper = await this.availableHelper()
      const result = await helper.request({ op: 'resolveWindow', windowId, lookupTimeoutMs: this.config.helperTimeoutMs,
        axTimeoutMs: this.config.axTimeoutMs, minWindowSize: this.config.minWindowSize }, signal)
      if (result.windowId === null || typeof result.windowId === 'string' && result.windowId.length > 0) return result.windowId
      throw new AppCastError('capture-failed', 'Application capture helper returned an invalid presentation window.')
    } finally {
      this.users--
    }
  }

  /** Release the helper after admission or capture teardown when no operation still needs it.
   * @returns Completion of idle helper shutdown.
   */
  async closeIfIdle(): Promise<void> {
    if (!this.users && this.helper) await this.closeHelper(this.helper)
  }

  /** Present one window until its capture lifetime ends or the helper reports source loss. The helper resolves the
   * window's owning process and the display metadata from the operating system.
   * @param id Viewer-owned capture identity.
   * @param windowId Provider-issued window identifier from the CUA access.
   * @param signal Capture lifetime.
   * @param display Receives presentation state without access to producer credentials.
   * @param overlayPid Expected owner of an overlay window. Omission selects ordinary window capture.
   * @returns Completion after the channel and native producer close. Rejects with a classified failure when the helper
   * cannot start the window, returns invalid display metadata or fails while streaming.
   */
  async run(id: AppCastId, windowId: string, signal: AbortSignal, display: Display, overlayPid?: number): Promise<void> {
    this.users++
    try {
      await this.stream(id, windowId, signal, display, overlayPid)
    } finally {
      this.users--
      await this.closeIfIdle()
    }
  }

  private async stream(id: AppCastId, windowId: string, signal: AbortSignal, display: Display, overlayPid?: number): Promise<void> {
    const frames = this.ctx.get('frameForwarding')
    if (!frames) throw new AppCastError('capture-unavailable', 'Desktop frame forwarding was unloaded.')
    const helper = await this.availableHelper()
    const channel = await frames.channel()
    const ended = Promise.withResolvers<void>()
    let deliveryError: Error | undefined
    let closingChannel: Promise<void> | undefined
    const stop = (): void => {
      closingChannel ??= frames.close(channel.rx)
      void closingChannel.catch((error: unknown) => { this.ctx.logger.warn(error) })
      ended.resolve()
    }
    signal.addEventListener('abort', stop, { once: true })
    let failure: AppCastError | undefined
    try {
      if (signal.aborted) return
      this.producers.set(id, { helper, display, fail: (error) => { deliveryError = failureOf(error); stop() } })
      const started = startResultSchema.safeParse(await helper.request({ op: 'start', cast: id, tx: channel.tx, windowId,
        ...overlayPid !== undefined && { overlayPid },
        frameRate: overlayPid === undefined ? this.config.frameRate : this.config.overlayFrameRate,
        resizeSettleMs: this.config.resizeSettleMs, connectTimeoutMs: this.config.connectTimeoutMs }))
      if (!started.success) throw new AppCastError('capture-failed', 'Application capture helper returned invalid window metadata.')
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- The capture can end while the native start is pending.
      if (!signal.aborted && !deliveryError) {
        display.ready({ rx: channel.rx }, started.data)
        await ended.promise
      }
      if (deliveryError) throw deliveryError
    } catch (error) {
      failure = failureOf(error)
      throw failure
    } finally {
      signal.removeEventListener('abort', stop)
      stop()
      try {
        const settled = await Promise.allSettled([closingChannel, this.producers.get(id)?.helper.request({ op: 'stop', cast: id })])
        const failures = settled.filter(result => result.status === 'rejected')
        if (failures.length) {
          await this.closeHelper(helper)
          const shutdown = /* plain-error: Groups the shutdown rejections; failureOf classifies the group. */ new AggregateError(
            failures.map((result): unknown => result.reason), 'Application capture shutdown failed')
          // A capture that already failed keeps its own reason; the shutdown failure is still logged.
          if (failure === undefined) throw shutdown
          this.ctx.logger.warn(shutdown)
        }
      } finally {
        this.producers.delete(id)
      }
    }
  }

  private closeHelper(helper: Helper): Promise<void> {
    if (this.helper !== helper) return helper.close()
    this.helper = undefined
    this.closing = helper.close().finally(() => { this.closing = undefined })
    return this.closing
  }

  private async availableHelper(): Promise<Helper> {
    while (this.closing) await this.closing
    if (this.helper) return this.helper
    const helper = new Helper(this.start(), this.config.helperTimeoutMs, (event) => {
      const producer = this.producers.get(event.cast as AppCastId)
      if (!producer || producer.helper !== helper) return
      if (event.event === 'resized') producer.display.resize?.(event.width, event.height)
      else if (event.reason === 'error') producer.fail(new HelperError('native-error', event.message ?? 'Application capture failed.'))
      else if (event.reason !== 'stopped') producer.display.ended()
    }, () => {
      if (this.helper === helper) void this.closeHelper(helper).catch((error: unknown) => { this.ctx.logger.warn(error) })
      for (const producer of this.producers.values()) {
        /* v8 ignore else -- run() registers producers on a replacement only after this helper's close, which reports its exit. */
        if (producer.helper === helper) producer.fail(new HelperError('native-error', 'The application capture helper exited.'))
      }
    })
    this.helper = helper
    return helper
  }

  /**
   * Where the platform's Computer Use helper holds the screen-capture grant, it starts the capture helper as its
   * companion so the grant covers previews; elsewhere the helper is Desktop's own child.
   */
  private start(): HelperProcess {
    const launcher = this.ctx.get('cuaCompanionLauncher')
    if (launcher) return startCompanion(launcher)
    const suffix = process.platform === 'win32' ? '.exe' : ''
    // A packaged Desktop loads this module from app.asar, while the helper it spawns is unpacked beside it.
    const path = resolve(this.packageRoot, 'native/bin', `${process.platform}-${process.arch}`, 'dsh-app-cast-helper' + suffix)
      .replace(/([\\/])app\.asar(?=[\\/])/u, '$1app.asar.unpacked')
    if (!existsSync(path)) throw new AppCastError('capture-unavailable', 'The application capture helper has not been built.')
    return this.ctx.subprocess.spawn({ argv: [path], cwd: dirname(path),
      stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'inherit' }, graceMs: this.config.helperTimeoutMs })
  }
}
