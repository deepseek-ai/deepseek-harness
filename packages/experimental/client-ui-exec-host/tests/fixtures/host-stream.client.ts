/** A scripted `execHostOption.watchHosts` stream for browser-half tests. */
import type { ExecHostOptionHost } from '../../src/types.ts'

/** The stream a test drives, and what it observed. */
export interface HostStream {
  /** The generated namespace method. */
  readonly watchHosts: (signal: AbortSignal) => AsyncGenerator<readonly ExecHostOptionHost[]>
  /** The signal of each subscription the plugin opened, oldest first. */
  readonly opened: AbortSignal[]
  /** Change the Host's list and send it to the open subscription. */
  publish(next: readonly ExecHostOptionHost[]): void
  /** Decide how every subscription goes from now on: it stays open, ends, or fails. */
  script(next: 'open' | 'ended' | Error): void
}

/**
 * Script the Host's execution-host list.
 * @param first - the list a new subscription reads first.
 * @returns the namespace method and its controls.
 */
export function hostStream(first: readonly ExecHostOptionHost[]): HostStream {
  let list = first
  let version = 0
  let outcome: 'open' | 'ended' | Error = 'open'
  let wake = Promise.withResolvers<undefined>()
  const poke = (): void => {
    wake.resolve(undefined)
    wake = Promise.withResolvers<undefined>()
  }
  const opened: AbortSignal[] = []
  async function* watchHosts(signal: AbortSignal): AsyncGenerator<readonly ExecHostOptionHost[]> {
    opened.push(signal)
    signal.addEventListener('abort', poke, { once: true })
    let seen = -1
    while (!signal.aborted) {
      if (outcome instanceof Error) throw outcome
      if (outcome === 'ended') return
      if (seen === version) await wake.promise
      else {
        seen = version
        yield list
      }
    }
  }
  return {
    watchHosts,
    opened,
    publish(next) {
      list = next
      version++
      poke()
    },
    script(next) {
      outcome = next
      poke()
    },
  }
}
