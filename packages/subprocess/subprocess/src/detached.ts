/**
 * Start a desktop program detached from the Host: open-in-app adapters and browser use's store and extension pages.
 * @module @deepseek-ai/dsh-subprocess/detached
 */
import { spawn } from 'node:child_process'
import { scrubbedParentEnv } from './index.ts'

/** Process options for one {@link launchDetached} call. */
export interface DetachedLaunchOptions {
  /** How long an immediate failure still rejects; a program still running after it counts as started. */
  readonly watchMs: number
  /** Entries added to the scrubbed environment, such as a launcher's own settings. */
  readonly env?: Readonly<Record<string, string>> | undefined
  /** Hide the program's window on Windows; GUI programs leave it unset. */
  readonly windowsHide?: boolean | undefined
}

/**
 * Launch a program detached from this process: the child gets a credential-scrubbed environment (never the Host's
 * `*KEY*`/`*SECRET*` variables) without an inherited `ELECTRON_RUN_AS_NODE`, plus explicit entries, holds no stdio pipe,
 * and outlives DSH. Launch success is decoupled from process exit, since launchers such as kitty, the JetBrains IDEs,
 * or a Linux browser binary stay in the foreground for their whole window lifetime; the watch window only catches
 * launchers that fail immediately. Rejects on a spawn failure and on a nonzero exit inside the window; a child still
 * running when the window closes is unrefed and counted launched, never killed.
 * @param command - Executable path or PATH name.
 * @param args - Arguments, never a shell string.
 * @param options - Watch-window length and process options.
 * @returns After the launch counts as successful.
 */
export function launchDetached(command: string, args: readonly string[], options: DetachedLaunchOptions): Promise<void> {
  return new Promise((resolve, reject) => {
    // Desktop runs the Host with ELECTRON_RUN_AS_NODE=1; inheriting it starts Electron apps such as VS Code in Node mode.
    // Windows environment names are case-insensitive.
    const base = Object.fromEntries(Object.entries(scrubbedParentEnv())
      .filter(([name]) => name.toUpperCase() !== 'ELECTRON_RUN_AS_NODE'))
    const child = spawn(command, [...args], {
      detached: true,
      stdio: 'ignore',
      windowsHide: options.windowsHide,
      env: { ...base, ...options.env },
    })
    let settled = false
    const settle = (outcome: () => void): void => {
      if (settled) return
      settled = true
      clearTimeout(watch)
      child.unref()
      outcome()
    }
    const watch = setTimeout(() => { settle(resolve) }, options.watchMs)
    child.on('error', (error) => { settle(() => { reject(error) }) })
    child.on('exit', (code, signalName) => {
      if (code === 0) settle(resolve)
      else {
        settle(() => {
          reject(/* plain-error: callers classify or translate launch failures. */ new Error(
            `launcher exited with code ${String(code)}, signal ${String(signalName)}`))
        })
      }
    })
  })
}
