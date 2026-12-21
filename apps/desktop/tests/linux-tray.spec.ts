import { expect, it, vi } from 'vitest'
import { hasLinuxTrayHost, hasLinuxTrayItem } from '../src/linux-tray.ts'

const execute = vi.hoisted(() => vi.fn<() => Promise<{ stdout: string }>>())
vi.mock('node:child_process', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:child_process')>()
  const { promisify } = await import('node:util')
  return { ...original, execFile: Object.assign(vi.fn(), { [promisify.custom]: execute }) }
})

it.each(['@', '/'])('matches only the current process in tray entries separated by %s', async (separator) => {
  execute.mockResolvedValueOnce({ stdout: '{"data":true}' })
  expect(await hasLinuxTrayHost()).toBe(true)
  execute.mockResolvedValueOnce({ stdout: '{"data":true}' })
    .mockResolvedValueOnce({ stdout: JSON.stringify({ data: [`:1.42${separator}StatusNotifierItem`] }) })
    .mockResolvedValueOnce({ stdout: JSON.stringify({ data: [process.pid] }) })
  expect(await hasLinuxTrayItem()).toBe(true)
  expect(execute).toHaveBeenLastCalledWith('busctl', expect.arrayContaining(['GetConnectionUnixProcessID', ':1.42']), expect.any(Object))
})

it('rejects a missing host and indicators belonging to other processes', async () => {
  execute.mockResolvedValueOnce({ stdout: '{"data":false}' })
  expect(await hasLinuxTrayHost()).toBe(false)
  execute.mockResolvedValueOnce({ stdout: '{"data":true}' })
    .mockResolvedValueOnce({ stdout: '{"data":[":1.43/StatusNotifierItem"]}' })
    .mockResolvedValueOnce({ stdout: JSON.stringify({ data: [process.pid + 1] }) })
  expect(await hasLinuxTrayItem()).toBe(false)
})
