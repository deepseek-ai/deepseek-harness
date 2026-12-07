/** ZIP fixtures shared by the importer specs. */
import { strToU8, zipSync } from 'fflate'
import type { Zippable } from 'fflate'

/** A ZIP whose deflated entry `name` has its compressed data overwritten. */
export function damagedZip(entries: Record<string, Uint8Array>, name: string): Uint8Array {
  const archive = zipSync({ ...entries, [name]: [strToU8('compressible '.repeat(64)), { level: 9 }] })
  const encoded = strToU8(name)
  // The first occurrence of the name ends its local header; deflate data follows (no extra field).
  const start = Buffer.from(archive).indexOf(Buffer.from(encoded)) + encoded.length
  archive.fill(0xff, start, start + 4)
  return archive
}

/**
 * A ZIP that lists two entries under one name: every occurrence of `alias` in the
 * local and central headers is rewritten to the equally long `duplicate`.
 */
export function duplicateNameZip(entries: Zippable, duplicate: string, alias: string): Uint8Array {
  const archive = zipSync(entries)
  const from = Buffer.from(strToU8(alias))
  const to = Buffer.from(strToU8(duplicate))
  if (from.length !== to.length) throw new Error('the duplicate and alias names must have the same length')
  const bytes = Buffer.from(archive.buffer, archive.byteOffset, archive.byteLength)
  for (let at = bytes.indexOf(from); at !== -1; at = bytes.indexOf(from, at + from.length)) to.copy(bytes, at)
  return archive
}

/**
 * A ZIP whose central directory declares `declared` uncompressed bytes for
 * entry `name` regardless of its real size.
 */
export function misdeclaredZip(entries: Zippable, name: string, declared: number): Uint8Array {
  const archive = zipSync(entries)
  const encoded = Buffer.from(strToU8(name))
  const bytes = Buffer.from(archive.buffer, archive.byteOffset, archive.byteLength)
  // The second occurrence of the name follows its 46-byte central directory header; the size field sits at offset 24.
  const central = bytes.indexOf(encoded, bytes.indexOf(encoded) + encoded.length) - 46
  bytes.writeUInt32LE(declared, central + 24)
  return archive
}

/** One stored entry of an archive written by {@link writtenZip}. */
export interface WrittenEntry {
  readonly name: Uint8Array
  readonly data: Uint8Array
  /** Keeps the entry's position in a ZIP64 extra field of its directory record instead of the 32-bit field. */
  readonly zip64?: boolean
  /** Compression method the headers name; the data is stored as given. */
  readonly method?: number
}

/**
 * A ZIP written record by record, for directory forms `zipSync` does not produce: a compression method of choice, a
 * ZIP64 extra field, and a ZIP64 end record with its locator. Every entry is stored uncompressed.
 * @param entries - entries in archive order.
 * @param end - `zip64` writes the ZIP64 end record and saturates the end record.
 * @returns the archive bytes.
 */
export function writtenZip(entries: readonly WrittenEntry[], end: { zip64?: boolean } = {}): Uint8Array {
  const parts: Buffer[] = []
  let length = 0
  const push = (part: Buffer): void => { parts.push(part); length += part.length }
  const directory: Buffer[] = []
  for (const entry of entries) {
    const method = entry.method ?? 0
    const offset = length
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(method, 8)
    local.writeUInt32LE(entry.data.length, 18)
    local.writeUInt32LE(entry.data.length, 22)
    local.writeUInt16LE(entry.name.length, 26)
    push(local); push(Buffer.from(entry.name)); push(Buffer.from(entry.data))

    const zip64 = Buffer.alloc(entry.zip64 === true ? 12 : 0)
    if (entry.zip64 === true) {
      zip64.writeUInt16LE(1, 0)
      zip64.writeUInt16LE(8, 2)
      zip64.writeBigUInt64LE(BigInt(offset), 4)
    }
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(method, 10)
    central.writeUInt32LE(entry.data.length, 20)
    central.writeUInt32LE(entry.data.length, 24)
    central.writeUInt16LE(entry.name.length, 28)
    central.writeUInt16LE(zip64.length, 30)
    central.writeUInt32LE(entry.zip64 === true ? 0xffffffff : offset, 42)
    directory.push(central, Buffer.from(entry.name), zip64)
  }
  const directoryOffset = length
  for (const part of directory) push(part)
  const directoryBytes = length - directoryOffset
  if (end.zip64 === true) {
    const record = Buffer.alloc(56)
    record.writeUInt32LE(0x06064b50, 0)
    record.writeBigUInt64LE(44n, 4)
    record.writeBigUInt64LE(BigInt(entries.length), 24)
    record.writeBigUInt64LE(BigInt(entries.length), 32)
    record.writeBigUInt64LE(BigInt(directoryBytes), 40)
    record.writeBigUInt64LE(BigInt(directoryOffset), 48)
    const locator = Buffer.alloc(20)
    locator.writeUInt32LE(0x07064b50, 0)
    locator.writeBigUInt64LE(BigInt(length), 8)
    locator.writeUInt32LE(1, 16)
    push(record); push(locator)
  }
  const last = Buffer.alloc(22)
  last.writeUInt32LE(0x06054b50, 0)
  last.writeUInt16LE(end.zip64 === true ? 0xffff : entries.length, 8)
  last.writeUInt16LE(end.zip64 === true ? 0xffff : entries.length, 10)
  last.writeUInt32LE(directoryBytes, 12)
  last.writeUInt32LE(end.zip64 === true ? 0xffffffff : directoryOffset, 16)
  push(last)
  return new Uint8Array(Buffer.concat(parts))
}
