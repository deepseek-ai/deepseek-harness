/**
 * The Windows form of the lock: a named kernel semaphore (count 1) whose name is derived from the lock path.
 * A kernel object has no file-system presence, so the lock's directory can be read, searched, and removed
 * while the lock is held. The object is destroyed when its last handle closes, including when the holding
 * process ends, so the next acquisition finds a free lock.
 * @module @deepseek-ai/dsh-file-lock/win32
 */

import { createHash } from 'node:crypto'
import { resolve } from 'node:path'

type CreateSemaphoreW = (security: null, initial: number, maximum: number, name: string) => number
type WaitForSingleObject = (handle: number, milliseconds: number) => number
type ReleaseSemaphore = (handle: number, count: number, previous: null) => number
type CloseHandle = (handle: number) => number
type GetLastError = () => number

interface Win32Bindings {
  createSemaphoreW: CreateSemaphoreW
  waitForSingleObject: WaitForSingleObject
  releaseSemaphore: ReleaseSemaphore
  closeHandle: CloseHandle
  getLastError: GetLastError
}

/** A failed Win32 call, carrying the fields of a Node system error. */
interface Win32ErrnoException extends NodeJS.ErrnoException {
  win32Code: number
}

/**
 * Name prefix of the semaphore, in the login session's `Local\` namespace. Released Session persistence
 * versions hold their write lock under this name; another name would let two versions write one Session at
 * the same time.
 */
const SEMAPHORE_NAME_PREFIX = 'Local\\dsh-session-lock-'

const WAIT_OBJECT_0 = 0
const WAIT_TIMEOUT = 0x00000102
const ERROR_ACCESS_DENIED = 5
const ERROR_INVALID_NAME = 123

// Holds only the bound kernel32 functions, which are the same for every caller in the process.
let bindings: Win32Bindings | undefined

/** Bind the Win32 calls on first use, so a process on another platform never loads Koffi. */
async function win32(): Promise<Win32Bindings> {
  if (bindings !== undefined) return bindings
  const koffi = (await import('koffi')).default
  const kernel32 = koffi.load('kernel32.dll')
  bindings = {
    createSemaphoreW: kernel32.func('__stdcall', 'CreateSemaphoreW', 'intptr', ['void*', 'int', 'int', 'str16']) as CreateSemaphoreW,
    waitForSingleObject: kernel32.func('__stdcall', 'WaitForSingleObject', 'uint', ['intptr', 'uint']) as WaitForSingleObject,
    releaseSemaphore: kernel32.func('__stdcall', 'ReleaseSemaphore', 'int', ['intptr', 'int', 'void*']) as ReleaseSemaphore,
    closeHandle: kernel32.func('__stdcall', 'CloseHandle', 'int', ['intptr']) as CloseHandle,
    getLastError: kernel32.func('__stdcall', 'GetLastError', 'uint', []) as GetLastError,
  }
  return bindings
}

function errnoCode(win32Code: number): string {
  switch (win32Code) {
    case ERROR_ACCESS_DENIED:
      return 'EACCES'
    case ERROR_INVALID_NAME:
      return 'EINVAL'
    default:
      return 'EIO'
  }
}

function win32Error(syscall: string, win32Code: number, path: string): Win32ErrnoException {
  const code = errnoCode(win32Code)
  const error = /* plain-error: the form of the system errors the POSIX lock rejects with */ new Error(
    `${syscall} ${code} (Win32 ${win32Code}): ${path}`,
  ) as Win32ErrnoException
  error.code = code
  error.errno = win32Code
  error.syscall = syscall
  error.path = path
  error.win32Code = win32Code
  return error
}

/**
 * Take the semaphore of a lock path without waiting.
 * @param path - the lock path the semaphore's name is derived from, compared without case as Windows paths are.
 * @returns the open semaphore handle, or `undefined` while another handle holds the semaphore.
 * @throws a system error carrying `win32Code` when the semaphore cannot be created or waited on.
 */
export async function acquireSemaphoreWin32(path: string): Promise<number | undefined> {
  const api = await win32()
  const name = `${SEMAPHORE_NAME_PREFIX}${createHash('sha256').update(resolve(path).toLowerCase()).digest('hex')}`
  const handle = api.createSemaphoreW(null, 1, 1, name)
  if (handle === 0) throw win32Error('CreateSemaphoreW', api.getLastError(), path)
  const wait = api.waitForSingleObject(handle, 0)
  if (wait === WAIT_OBJECT_0) return handle
  const failure = api.getLastError()
  api.closeHandle(handle)
  if (wait === WAIT_TIMEOUT) return undefined
  throw win32Error('WaitForSingleObject', failure, path)
}

/**
 * Give up a semaphore taken with {@link acquireSemaphoreWin32}: restore its count and close the handle.
 * @param handle - the open semaphore handle.
 * @param path - the lock path, named in a failure.
 * @throws a system error carrying `win32Code` when the count cannot be restored or the handle cannot be closed.
 */
export async function releaseSemaphoreWin32(handle: number, path: string): Promise<void> {
  const api = await win32()
  const released = api.releaseSemaphore(handle, 1, null)
  const closed = api.closeHandle(handle)
  if (released === 0 || closed === 0) throw win32Error('ReleaseSemaphore', api.getLastError(), path)
}
