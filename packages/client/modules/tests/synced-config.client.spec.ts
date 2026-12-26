/** Client side of synced configuration: JSON equality, subscription updates, and release lifecycle. */
import { expect, it, vi } from 'vitest'
import { SyncedConfigEntry } from '../src/client/synced-config.ts'

it('compares field values as JSON, so an empty array and an empty object differ while reordered keys do not', () => {
  const entry = new SyncedConfigEntry({ list: [], map: { a: 1, b: 2 } })
  expect(entry.config).toBeUndefined()
  type Ref = { get(): unknown; subscribe(listener: () => void): () => void }
  const config = entry.activate() as { list: Ref; map: Ref }
  expect(entry.config).toBe(config)
  const list = vi.fn()
  const map = vi.fn()
  config.list.subscribe(list)
  config.map.subscribe(map)
  entry.update({ list: {}, map: { b: 2, a: 1 }, extra: 1 })
  expect(config.list.get()).toEqual({})
  expect(list).toHaveBeenCalledOnce()
  expect(map).not.toHaveBeenCalled()
  expect(entry.empty).toBe(false)
  entry.release()
  expect(entry.config).toBeUndefined()
  entry.update({})
  expect(entry.empty).toBe(true)
  expect(config.list.get()).toEqual({})
})
