/**
 * Restore the registration context around callbacks without replacing native promises or filling missing
 * handlers. Native await bypasses these hooks. Rewritten modules restore their own snapshots and other
 * code relies on the run stack.
 * @see [Use this package](../../../README.md#use-this-package)
 */
import { bindAsyncContext, captureAsyncContext, runWithAsyncContext } from '../../node/builtin_modules/implemented/async_hooks.ts'

type Handler = ((value: never) => unknown) | null | undefined

let installed = false

/** Wrap one handler slot, leaving a non-function slot exactly as it was. */
const bindSlot = (handler: Handler, snapshot: ReturnType<typeof captureAsyncContext>): Handler => {
  if (typeof handler !== 'function') return handler
  return (value: never) => runWithAsyncContext(snapshot, () => handler(value))
}

/**
 * Patch the platform registration points. Idempotent; call once from the worker
 * entry before the host tree boots.
 */
export function installAsyncContextHooks(): void {
  if (installed) return
  installed = true

  // eslint-disable-next-line @typescript-eslint/unbound-method -- the pristine `then` is `.call`ed on its own promise below
  const nativeThen = Promise.prototype.then
  // A browser has no async-context tracking, so registration points are where a
  // store can be captured at all — patching them is the point of this module.
  Promise.prototype.then = function patchedThen<T, R1, R2>(
    this: Promise<T>,
    onFulfilled?: ((value: T) => R1 | PromiseLike<R1>) | null,
    onRejected?: ((reason: unknown) => R2 | PromiseLike<R2>) | null,
  ): Promise<R1 | R2> {
    const snapshot = captureAsyncContext()
    if (snapshot === undefined) return nativeThen.call(this, onFulfilled, onRejected) as Promise<R1 | R2>
    return nativeThen.call(
      this,
      bindSlot(onFulfilled as Handler, snapshot) as typeof onFulfilled,
      bindSlot(onRejected as Handler, snapshot) as typeof onRejected,
    ) as Promise<R1 | R2>
  }

  const nativeQueueMicrotask = globalThis.queueMicrotask.bind(globalThis)
  globalThis.queueMicrotask = (callback: VoidFunction): void => {
    nativeQueueMicrotask(bindAsyncContext(callback))
  }

  const nativeFetch = globalThis.fetch.bind(globalThis)
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const snapshot = captureAsyncContext()
    if (snapshot === undefined) return nativeFetch(input, init)
    // Bind the response continuation to the call site, for consumers that hand
    // the promise on before attaching handlers. `nativeThen` keeps the chain native.
    return nativeThen.call(
      nativeFetch(input, init),
      (response: Response) => runWithAsyncContext(snapshot, () => response),
      (reason: unknown) => runWithAsyncContext(snapshot, () => { throw reason }),
    ) as Promise<Response>
  })
}
