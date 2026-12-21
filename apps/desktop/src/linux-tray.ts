/** StatusNotifier queries for the session tray host and this process’s registered indicator. */
import { scrubbedParentEnv } from '@deepseek-ai/dsh-subprocess'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const watcher = 'org.kde.StatusNotifierWatcher'

async function busValue(...args: string[]): Promise<unknown> {
  const { stdout } = await promisify(execFile)('busctl', ['--user', '--json=short', ...args], { env: scrubbedParentEnv(), timeout: 1500 })
  const reply: unknown = JSON.parse(stdout)
  return typeof reply === 'object' && reply !== null && 'data' in reply ? reply.data : undefined
}

async function trayValue(...args: string[]): Promise<unknown> {
  try { return await busValue(...args) } catch (_error) {
    // The watcher, busctl, or an individual indicator can disappear before the query completes.
    return undefined
  }
}

/** @returns Whether the session bus has a StatusNotifier watcher with a registered host. */
export async function hasLinuxTrayHost(): Promise<boolean> {
  return await trayValue('get-property', watcher, '/StatusNotifierWatcher', watcher, 'IsStatusNotifierHostRegistered') === true
}

/** Check the current session's tray host and the Electron process's own registered indicator before hiding the workspace.
 * @returns False when the host, item, or bus query is unavailable.
 */
export async function hasLinuxTrayItem(): Promise<boolean> {
  const property = (name: string) => trayValue('get-property', watcher, '/StatusNotifierWatcher', watcher, name)
  const [host, items] = await Promise.all([property('IsStatusNotifierHostRegistered'), property('RegisteredStatusNotifierItems')])
  if (host !== true || !Array.isArray(items)) return false
  for (const item of items) {
    if (typeof item !== 'string') continue
    // GNOME AppIndicator separates a unique bus name from its object path with @.
    const [service] = item.split(/[@/]/u)
    if (!service) continue
    const pid = await trayValue('call', 'org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'GetConnectionUnixProcessID', 's', service)
    if (Array.isArray(pid) && pid[0] === process.pid) return true
  }
  return false
}
