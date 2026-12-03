/** Temporary files and directories owned by the running test. */
import { fstatSync, readSync } from 'node:fs'
import { mkdtemp, open, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { onTestFinished } from 'vitest'

/**
 * Create a directory that is removed when the running test finishes.
 * @returns its absolute path.
 */
export async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-chat-import-'))
  onTestFinished(() => rm(directory, { recursive: true, force: true }))
  return directory
}

/**
 * Write archive bytes to a file and open it for reading. The file is closed and removed when the running test finishes.
 * @param bytes - complete archive bytes.
 * @returns the open descriptor.
 */
export async function archiveFile(bytes: Uint8Array): Promise<number> {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-chat-import-'))
  const file = await open(join(directory, 'export.zip'), 'w+')
  onTestFinished(async () => {
    await file.close()
    await rm(directory, { recursive: true, force: true })
  })
  await file.writeFile(bytes)
  return file.fd
}

/**
 * Read every byte of an open file from its start, wherever the descriptor's position is.
 * @param fd - open descriptor.
 * @returns the file's bytes.
 */
export function fileBytes(fd: number): Uint8Array {
  const bytes = new Uint8Array(fstatSync(fd).size)
  readSync(fd, bytes, 0, bytes.byteLength, 0)
  return bytes
}

/**
 * Tell whether a descriptor is still open.
 * @param fd - descriptor to probe.
 * @returns false once the descriptor was closed.
 */
export function isOpen(fd: number): boolean {
  try {
    fstatSync(fd)
    return true
  } catch {
    // fstat fails with EBADF on a closed descriptor.
    return false
  }
}
