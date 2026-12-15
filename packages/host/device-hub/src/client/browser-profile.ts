/** Origin-local browser profile key used by authenticated device presence. */
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'

const DATABASE = 'dsh.device-hub'
const STORE = 'profile'
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u

/**
 * Read or create the private profile key in a single transaction shared by all tabs for this origin.
 * @param signal - cancellation of the authenticated presence stream opening the profile.
 * @returns the committed UUID, or null to keep the login-scoped identity when storage is unavailable.
 */
export async function browserProfileKey(signal: AbortSignal): Promise<string | null> {
  if (signal.aborted) return null
  try {
    const opening = indexedDB.open(DATABASE, 1)
    const result = Promise.withResolvers<string | null>()
    let pending = true
    const unavailable = (): void => { pending = false; result.resolve(null) }
    signal.addEventListener('abort', unavailable, { once: true })
    opening.onerror = unavailable
    opening.onblocked = unavailable
    opening.onupgradeneeded = () => { opening.result.createObjectStore(STORE) }
    opening.onsuccess = () => {
      const db = opening.result
      try {
        if (!pending) return
        const tx = db.transaction(STORE, 'readwrite')
        const store = tx.objectStore(STORE)
        const read = store.get('key')
        let key: string | null = null
        tx.onabort = unavailable
        tx.oncomplete = () => { result.resolve(key) }
        read.onsuccess = () => {
          if (!pending) return
          const existing: unknown = read.result
          if (typeof existing === 'string' && UUID_V4.test(existing)) { key = existing; return }
          try {
            key = randomUUID()
            store.put(key, 'key')
          } catch (_profileWriteUnavailable) { unavailable() }
        }
      } catch (_databaseUnavailable) { unavailable() } finally { db.close() }
    }
    try { return await result.promise } finally { signal.removeEventListener('abort', unavailable) }
  } catch (_storageUnavailable) { return null }
}
