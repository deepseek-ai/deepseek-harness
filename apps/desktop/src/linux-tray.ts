import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const watcher = 'org.kde.StatusNotifierWatcher'

async function busValue(...args: string[]): Promise<unknown> {
  const { stdout } = await promisify(execFile)('busctl', ['--user', '--json=short', ...args], { timeout: 1500 })
  const reply: unknown = JSON.parse(stdout)
  return typeof reply === 'object' && reply !== null && 'data' in reply ? reply.data : undefined
}

/** Check the current session's tray host and the Electron process's own registered indicator before hiding the workspace.
 * @returns False when the host, item, or bus query is unavailable.
 */
export async function hasLinuxTrayItem(): Promise<boolean> {
  try {
    const property = (name: string) => busValue('get-property', watcher, '/StatusNotifierWatcher', watcher, name)
    const [host, items] = await Promise.all([property('IsStatusNotifierHostRegistered'), property('RegisteredStatusNotifierItems')])
    if (host !== true || !Array.isArray(items)) return false
    for (const item of items) {
      if (typeof item !== 'string') continue
      // GNOME AppIndicator separates a unique bus name from its object path with @.
      const [service] = item.split(/[@/]/u)
      if (!service) continue
      try {
        const pid = await busValue('call', 'org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'GetConnectionUnixProcessID', 's', service)
        if (Array.isArray(pid) && pid[0] === process.pid) return true
      } catch (_error) { /* An indicator can disappear between the registry and owner queries. */ }
    }
  } catch (_error) { /* A desktop without a reachable watcher or busctl uses ordinary quit. */ }
  return false
}
