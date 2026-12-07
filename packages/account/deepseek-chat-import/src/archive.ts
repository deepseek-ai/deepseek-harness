/**
 * Read-only view of one DeepSeek chat export ZIP archive in a file. Opening
 * reads the whole central directory; a pass reads only the entries it is
 * asked for, one at a time, and a by-name read serves a targeted fetch of one
 * entry. yauzl reads the archive through the caller's descriptor, so the
 * archive is never held in memory.
 */

import { HarnessError } from '@deepseek-ai/dsh-error'
import { fromFdPromise } from 'yauzl'
import type { Entry, ZipFile } from 'yauzl'
import type { DeepseekChatImportFailureReason } from './types.ts'

/** One entry the archive directory lists. */
export interface ExportEntryInfo {
  /** Entry name, such as `manifest.json` or `chat_sessions/{id}.json`. */
  readonly name: string
  /** Compressed size, in bytes. */
  readonly size: number
  /** Declared uncompressed size, in bytes. */
  readonly originalSize: number
  /** ZIP compression method: 0 is stored, 8 is deflated. */
  readonly compression: number
}

/** How one pass handles each entry it is shown. */
export interface ExportStreamHandler {
  /**
   * Decide whether one entry's bytes are needed, before it is read.
   * @param entry - directory record of the entry.
   * @returns true to deliver the bytes to {@link ExportStreamHandler.entry}, false to skip the entry.
   */
  select(entry: ExportEntryInfo): boolean
  /**
   * Consume one entry `select` accepted.
   * @param entry - the accepted entry's directory record.
   * @param data - complete uncompressed bytes.
   * @returns completes when the entry is handled; the pass waits for it before reading the next entry.
   */
  entry(entry: ExportEntryInfo, data: Uint8Array): Promise<void>
  /**
   * Report one entry the pass could not deliver; the pass continues with the next entry.
   * @param entry - the rejected entry's directory record.
   * @param error - the failed size check or the read failure.
   */
  reject(entry: ExportEntryInfo, error: ExportEntryError): void
}

/**
 * The upload cannot be imported as a whole. `code` is always `CHAT_IMPORT_FAILED`; `reason` is the category the import
 * routes send to the browser, which selects the user-facing explanation.
 */
export class ExportSourceError extends HarnessError {
  override readonly code: 'CHAT_IMPORT_FAILED'

  /**
   * @param reason - failure category shown to the user.
   * @param message - English diagnostic.
   * @param options - underlying cause.
   */
  constructor(readonly reason: DeepseekChatImportFailureReason, message: string, options?: ErrorOptions) {
    super(message, 'CHAT_IMPORT_FAILED', options)
    this.name = 'ExportSourceError'
    this.code = 'CHAT_IMPORT_FAILED'
  }
}

/** Why one entry cannot be read: it declares more than the per-entry byte limit, or its data is damaged. */
export type ExportEntryErrorCode = 'CHAT_IMPORT_ENTRY_TOO_LARGE' | 'CHAT_IMPORT_ENTRY_CORRUPT'

/**
 * One entry cannot be read. The import skips the conversation or image of a corrupt entry, and rejects the export
 * when a too-large or corrupt entry is its manifest or index.
 */
export class ExportEntryError extends HarnessError {
  override readonly code: ExportEntryErrorCode

  /**
   * @param message - English diagnostic naming the entry.
   * @param oversized - true when the entry declares more bytes than the per-entry limit, false when it is damaged.
   * @param options - underlying cause.
   */
  constructor(message: string, readonly oversized: boolean, options?: ErrorOptions) {
    const code = oversized ? 'CHAT_IMPORT_ENTRY_TOO_LARGE' : 'CHAT_IMPORT_ENTRY_CORRUPT'
    super(message, code, options)
    this.name = 'ExportEntryError'
    this.code = code
  }
}

/** Read-only view of one export archive. */
export interface ExportArchive {
  /**
   * Run one pass over the archive in directory order. Only the entries
   * `handler.select` accepts are read, one at a time; the pass waits for each
   * accepted entry to be handled before it reads the next. An entry over the
   * per-entry limit is rejected without being read, whether or not `select`
   * would accept it.
   * @param handler - per-entry decision, consumption, and rejection report.
   * @param signal - cancellation, checked before each entry and while one is read.
   * @returns completes after the last entry; an aborted pass throws the signal's reason.
   */
  stream(handler: ExportStreamHandler, signal: AbortSignal): Promise<void>
  /**
   * Read one entry by name.
   * @param entry - archive name, such as `manifest.json` or a conversation `export_path`.
   * @param signal - cancellation, checked while the entry is read.
   * @returns the entry bytes, or undefined when the archive has no such entry.
   * @throws {ExportEntryError} when the entry declares more than the per-entry byte limit, or cannot be read.
   */
  read(entry: string, signal: AbortSignal): Promise<Uint8Array | undefined>
}

/**
 * Open an export archive through a file descriptor and read its central
 * directory. Entries are read when a pass or a by-name read asks for them.
 * The descriptor stays the caller's, who closes it after the last read.
 * @param fd - descriptor of the complete ZIP file, open for reading.
 * @param maxEntryBytes - largest declared uncompressed size of one entry.
 * @param signal - cancellation.
 * @returns a reader over the archive.
 * @throws {ExportSourceError} `unreadable-archive` when the file is not a ZIP archive, its directory is damaged
 * or lists a stored entry whose two sizes differ, or more than one entry has the same name.
 */
export async function openExportArchive(fd: number, maxEntryBytes: number, signal: AbortSignal): Promise<ExportArchive> {
  signal.throwIfAborted()
  const entries = new Map<string, Entry>()
  let zip: ZipFile
  let duplicate: string | undefined
  try {
    // `ZipFile.close()` would close the caller's descriptor, so the archive is never closed through yauzl.
    zip = await fromFdPromise(fd, { lazyEntries: true, autoClose: false })
    for await (const entry of zip.eachEntry()) {
      if (entries.has(entry.fileName)) duplicate ??= entry.fileName
      entries.set(entry.fileName, entry)
    }
  } catch (error) {
    throw new ExportSourceError('unreadable-archive', 'the uploaded file is not a readable ZIP archive', { cause: error })
  }
  // A pass and a by-name read both look an entry up by name, so names are unique.
  if (duplicate !== undefined) throw new ExportSourceError('unreadable-archive', `the archive has more than one entry named ${duplicate}`)
  signal.throwIfAborted()
  return {
    stream: async (handler, streamSignal) => {
      for (const entry of entries.values()) {
        streamSignal.throwIfAborted()
        const info = infoOf(entry)
        const oversized = entrySizeError(info, maxEntryBytes)
        if (oversized !== undefined) {
          handler.reject(info, oversized)
          continue
        }
        if (!handler.select(info)) continue
        let data: Uint8Array
        try {
          data = await readEntry(zip, entry, streamSignal)
        } catch (error) {
          streamSignal.throwIfAborted()
          handler.reject(info, new ExportEntryError(`${info.name} cannot be decompressed`, false, { cause: error }))
          continue
        }
        await handler.entry(info, data)
      }
      streamSignal.throwIfAborted()
    },
    read: async (name, readSignal) => {
      readSignal.throwIfAborted()
      const entry = entries.get(name)
      if (entry === undefined) return undefined
      const oversized = entrySizeError(infoOf(entry), maxEntryBytes)
      if (oversized !== undefined) throw oversized
      try {
        return await readEntry(zip, entry, readSignal)
      } catch (error) {
        readSignal.throwIfAborted()
        throw new ExportEntryError(`${name} cannot be decompressed`, false, { cause: error })
      }
    },
  }
}

function infoOf(entry: Entry): ExportEntryInfo {
  return { name: entry.fileName, size: entry.compressedSize, originalSize: entry.uncompressedSize, compression: entry.compressionMethod }
}

/**
 * Read the uncompressed bytes of one entry that passed the size check. yauzl
 * fails the read as soon as the entry yields more bytes than it declares, and
 * at its end when it yields fewer.
 * @param zip - the open archive.
 * @param entry - directory record of the entry.
 * @param signal - cancellation, checked with each chunk.
 * @returns exactly the bytes the entry declares.
 * @throws {Error} for a missing local header, a compression method other than stored and deflated, a damaged
 * stream, a size other than the declared one, or an aborted read.
 */
async function readEntry(zip: ZipFile, entry: Entry, signal: AbortSignal): Promise<Uint8Array> {
  const stream = await zip.openReadStreamPromise(entry)
  try {
    const data = new Uint8Array(entry.uncompressedSize)
    let received = 0
    for await (const chunk of stream as AsyncIterable<Uint8Array>) {
      signal.throwIfAborted()
      data.set(chunk, received)
      received += chunk.length
    }
    return data
  } finally {
    // A read that stops early must not keep its place in the file.
    stream.destroy()
  }
}

/**
 * Why one entry exceeds the per-entry limit; undefined when the entry is acceptable. The declared size bounds what a
 * read keeps, because a read fails once the entry yields more.
 */
function entrySizeError(entry: ExportEntryInfo, maxEntryBytes: number): ExportEntryError | undefined {
  if (entry.originalSize <= maxEntryBytes) return undefined
  return new ExportEntryError(
    `${entry.name} declares ${entry.originalSize} uncompressed bytes, more than the ${maxEntryBytes}-byte entry limit`, true)
}
