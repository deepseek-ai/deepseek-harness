/** Ordered delivery of directory changes to scoped Host plugins. */
import { isDeepStrictEqual } from 'node:util'
import { FiberState, type Context } from '@deepseek-ai/cordis'
import type { DeviceDirectoryObservation, DeviceId, DeviceInfo, DeviceLifecycleEvent, DeviceObservation } from './types.ts'

type Listener<T> = (value: T) => void | Promise<void>

interface Observer<T> {
  readonly fiber: Context['fiber']
  readonly notify: Listener<T>
  readonly report: (error: unknown) => void
  readonly dispose: () => void
}

/** Delivers each committed change to the observers present when it was recorded. */
export class DeviceLifecycle {
  private readonly observers = new Set<Observer<DeviceLifecycleEvent>>()
  private readonly directory = new Set<Observer<DeviceDirectoryObservation>>()
  private readonly devices = new Map<DeviceId, Set<Observer<DeviceObservation>>>()
  private readonly current = new Map<DeviceId, DeviceInfo>()
  private readonly pending: (() => void)[] = []
  private busy = false

  /** @param owner - the Hub scope whose unload ends every subscription. */
  constructor(private readonly owner: Context) {}

  /** Whether any plugin observes device lifecycle events. */
  get observed(): boolean { return this.observers.size > 0 }

  /** Whether any plugin observes device content. */
  get observesDevices(): boolean { return this.directory.size > 0 || this.devices.size > 0 }

  /**
   * Enroll a scoped observer with its own initial directory snapshot.
   * @param ctx - plugin context owning the observer and its error reports.
   * @param listener - receives snapshots detached from the directory and other observers.
   * @param snapshot - directory contents at enrollment.
   * @returns idempotent disposer that also skips any queued deliveries.
   */
  observe(
    ctx: Context, listener: Listener<DeviceLifecycleEvent>, snapshot: Extract<DeviceLifecycleEvent, { type: 'snapshot' }>,
  ): () => void {
    return this.subscribe(ctx, this.observers, listener, snapshot, 'lifecycle')
  }

  /**
   * Enroll an observer for one directory ID.
   * @param ctx - plugin owning the observer.
   * @param id - device ID monitored by this subscription.
   * @param listener - receives the initial snapshot and subsequent device changes.
   * @param snapshot - directory projection when the subscription starts.
   * @returns idempotent disposer that also skips any queued deliveries.
   */
  observeDevice(
    ctx: Context, id: DeviceId, listener: Listener<DeviceObservation>, snapshot: DeviceInfo | undefined,
  ): () => void {
    const observers = this.devices.get(id) ?? new Set<Observer<DeviceObservation>>()
    return this.subscribe(ctx, observers, listener, { type: 'snapshot', device: snapshot ?? null }, 'content', () => {
      if (snapshot && !this.current.has(id)) this.current.set(id, snapshot)
      this.devices.set(id, observers)
      return () => {
        if (observers.size > 0) return
        this.devices.delete(id)
        if (this.directory.size === 0) this.current.delete(id)
      }
    })
  }

  /**
   * Enroll an observer for changes to every directory row.
   * @param ctx - plugin owning the observer.
   * @param listener - receives the initial directory snapshot and subsequent single-row changes.
   * @param devices - all rows when the subscription starts.
   * @returns idempotent disposer that also skips queued deliveries.
   */
  observeDirectory(ctx: Context, listener: Listener<DeviceDirectoryObservation>, devices: readonly DeviceInfo[]): () => void {
    return this.subscribe(ctx, this.directory, listener, { type: 'snapshot', devices }, 'content', () => {
      if (this.directory.size === 0) {
        for (const device of devices) this.current.set(device.id, device)
      }
      return () => {
        if (this.directory.size === 0) {
          for (const id of this.current.keys()) {
            if (!this.devices.has(id)) this.current.delete(id)
          }
        }
      }
    })
  }

  /**
   * Enqueue an observed device's latest projection if it differs from the last committed one.
   * @param id - device ID affected by the completed mutation.
   * @param read - projects that ID only when at least one subscriber is present.
   */
  publishDevice(id: DeviceId, read: () => DeviceInfo | undefined): void {
    const observers = this.devices.get(id)
    if (!observers && this.directory.size === 0) return
    const next = read()
    if (isDeepStrictEqual(this.current.get(id), next)) return
    if (next === undefined) this.current.delete(id)
    else this.current.set(id, next)
    const event: DeviceObservation = next === undefined ? { type: 'removed', deviceId: id } : { type: 'updated', device: next }
    this.batch(() => {
      if (observers) this.enqueue(observers, [...observers], [event])
      if (this.directory.size > 0) this.enqueue(this.directory, [...this.directory], [event])
    })
  }

  /**
   * Record a batch of changes for current observers.
   * @param events - directory changes in commit order.
   */
  publish(events: readonly DeviceLifecycleEvent[]): void {
    if (events.length > 0 && this.observed) this.enqueue(this.observers, [...this.observers], events)
  }

  /**
   * Defer delivery until the outermost directory operation has finished installing its effects.
   * @param change - synchronous directory mutation.
   * @returns the mutation result.
   */
  batch<T>(change: () => T): T {
    if (this.busy) return change()
    this.busy = true
    try {
      return change()
    } finally {
      try {
        // Reentrant mutations append after all events from the current commit.
        for (const deliver of this.pending) deliver()
      } finally {
        this.pending.length = 0
        this.busy = false
      }
    }
  }

  /** Stop current and queued deliveries when the Hub unloads. */
  close(): void {
    for (const observer of this.observers) observer.dispose()
    for (const observer of this.directory) observer.dispose()
    for (const observers of this.devices.values()) {
      for (const observer of observers) observer.dispose()
    }
    this.pending.length = 0
  }

  private subscribe<T>(
    ctx: Context, group: Set<Observer<T>>, listener: Listener<T>, initial: T, kind: 'lifecycle' | 'content',
    acquire?: () => () => void,
  ): () => void {
    const observer: Observer<T> = {
      fiber: ctx.fiber,
      notify: listener,
      report: (error) => { ctx.logger.warn(`Device ${kind} observer failed`, error) },
      dispose: () => { void release() },
    }
    const release = ctx.effect(() => {
      const cleanup = acquire?.()
      group.add(observer)
      return () => {
        group.delete(observer)
        cleanup?.()
      }
    }, `device-hub: ${kind} observer`)
    this.enqueue(group, [observer], [initial])
    return observer.dispose
  }

  private enqueue<T>(group: ReadonlySet<Observer<T>>, observers: readonly Observer<T>[], values: readonly T[]): void {
    this.batch(() => {
      this.pending.push(() => {
        for (const value of values) {
          for (const observer of observers) {
            // Cordis can start attribute cleanup before removing this observer's registration.
            if (group.has(observer) && observer.fiber.state !== FiberState.UNLOADING && this.owner.fiber.state !== FiberState.UNLOADING) {
              this.deliver(observer, value)
            }
          }
        }
      })
    })
  }

  private deliver<T>(observer: Observer<T>, value: T): void {
    try {
      const result = observer.notify(structuredClone(value))
      if (result !== undefined) void Promise.resolve(result).catch(observer.report)
    } catch (error) {
      observer.report(error)
    }
  }
}
