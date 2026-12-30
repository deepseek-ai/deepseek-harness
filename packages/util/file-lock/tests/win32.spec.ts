/**
 * Unit tests for the Windows semaphore calls with a stand-in kernel32 binding. Native Windows suites run the
 * real binding; these keep the name derivation, contention result, and Win32 failure mapping covered on every
 * host.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'

interface Kernel32StandIn {
  createSemaphoreW?: (name: string, initial: number, maximum: number) => number
  waitResult?: number
  releaseSemaphore?: (handle: number) => number
  closeHandle?: (handle: number) => number
  lastError?: number
}

async function importWithKernel32(standIn: Kernel32StandIn): Promise<typeof import('../src/win32.ts')> {
  vi.resetModules()
  vi.doMock('koffi', () => ({
    default: {
      load: () => ({
        func: (_convention: string, name: string) => {
          if (name === 'CreateSemaphoreW') {
            return (_security: null, initial: number, maximum: number, semaphoreName: string) =>
              (standIn.createSemaphoreW ?? (() => 7))(semaphoreName, initial, maximum)
          }
          if (name === 'WaitForSingleObject') return () => standIn.waitResult ?? 0
          if (name === 'ReleaseSemaphore') return standIn.releaseSemaphore ?? (() => 1)
          if (name === 'CloseHandle') return standIn.closeHandle ?? (() => 1)
          return () => standIn.lastError ?? 0 // GetLastError
        },
      }),
    },
  }))
  return import('../src/win32.ts')
}

afterEach(() => {
  vi.doUnmock('koffi')
  vi.resetModules()
})

describe('Windows lock semaphore', () => {
  it('takes a path-derived named semaphore with a zero-timeout wait', async () => {
    const created: Array<{ name: string; initial: number; maximum: number }> = []
    const record = (name: string, initial: number, maximum: number): number => {
      created.push({ name, initial, maximum })
      return 7
    }
    const { acquireSemaphoreWin32 } = await importWithKernel32({ createSemaphoreW: record })
    await expect(acquireSemaphoreWin32('C:\\s\\session.lock')).resolves.toBe(7)
    await acquireSemaphoreWin32('C:\\S\\SESSION.LOCK')
    await acquireSemaphoreWin32('C:\\s\\other.lock')

    // A count-1 semaphore in the login session's namespace under the name released Session locks use.
    expect(created[0]).toMatchObject({ initial: 1, maximum: 1 })
    expect(created[0]?.name).toMatch(/^Local\\dsh-session-lock-[0-9a-f]{64}$/)
    // Paths that differ only in case name one lock, as Windows paths do; another path names another lock.
    expect(created[1]?.name).toBe(created[0]?.name)
    expect(created[2]?.name).not.toBe(created[0]?.name)
  })

  it('reports a held semaphore as undefined and closes the handle it opened', async () => {
    const closed: number[] = []
    const { acquireSemaphoreWin32 } = await importWithKernel32({
      waitResult: 0x102,
      closeHandle: (handle) => { closed.push(handle); return 1 },
    })
    await expect(acquireSemaphoreWin32('C:\\s\\session.lock')).resolves.toBeUndefined()
    expect(closed).toEqual([7])
  })

  it('rejects create and wait failures with the Win32 code and its errno name', async () => {
    const createFailed = await importWithKernel32({ createSemaphoreW: () => 0, lastError: 5 })
    await expect(createFailed.acquireSemaphoreWin32('C:\\s\\session.lock')).rejects.toMatchObject({
      code: 'EACCES', errno: 5, win32Code: 5, syscall: 'CreateSemaphoreW', path: 'C:\\s\\session.lock',
    })

    const closed: number[] = []
    const waitFailed = await importWithKernel32({
      waitResult: 0xffffffff,
      lastError: 123,
      closeHandle: (handle) => { closed.push(handle); return 1 },
    })
    await expect(waitFailed.acquireSemaphoreWin32('C:\\s\\session.lock')).rejects.toMatchObject({
      code: 'EINVAL', win32Code: 123, syscall: 'WaitForSingleObject',
    })
    expect(closed).toEqual([7])

    const unmapped = await importWithKernel32({ createSemaphoreW: () => 0, lastError: 6 })
    await expect(unmapped.acquireSemaphoreWin32('C:\\s\\session.lock')).rejects.toMatchObject({ code: 'EIO', win32Code: 6 })
  })

  it('releases by restoring the count and then closing the handle', async () => {
    const order: string[] = []
    const { releaseSemaphoreWin32 } = await importWithKernel32({
      releaseSemaphore: (handle) => { order.push(`release:${handle}`); return 1 },
      closeHandle: (handle) => { order.push(`close:${handle}`); return 1 },
    })
    await releaseSemaphoreWin32(7, 'C:\\s\\session.lock')
    expect(order).toEqual(['release:7', 'close:7'])
  })

  it('rejects a release whose count restore or handle close fails', async () => {
    const restoreFailed = await importWithKernel32({ releaseSemaphore: () => 0, lastError: 5 })
    await expect(restoreFailed.releaseSemaphoreWin32(9, 'C:\\s\\session.lock')).rejects.toMatchObject({
      code: 'EACCES', win32Code: 5, syscall: 'ReleaseSemaphore', path: 'C:\\s\\session.lock',
    })
    const closeFailed = await importWithKernel32({ closeHandle: () => 0, lastError: 6 })
    await expect(closeFailed.releaseSemaphoreWin32(9, 'C:\\s\\session.lock')).rejects.toMatchObject({ code: 'EIO', win32Code: 6 })
  })
})
