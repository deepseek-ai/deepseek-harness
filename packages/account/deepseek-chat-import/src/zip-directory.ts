/**
 * Central directory of one ZIP archive held in memory, read with 64-bit
 * offsets. An archive past 4 GiB keeps its directory position and the
 * positions of its later entries in ZIP64 records, which fflate's directory
 * reader does not follow.
 */

const END_RECORD = 0x06054b50
const ZIP64_LOCATOR = 0x07064b50
const ZIP64_END_RECORD = 0x06064b50
const CENTRAL_HEADER = 0x02014b50
const LOCAL_HEADER = 0x04034b50
/** A 32-bit size or position field with this value keeps its real value in the entry's ZIP64 extra field. */
const IN_ZIP64 = 0xffffffff
/** Header id of the ZIP64 extra field. */
const ZIP64_EXTRA = 1
/** Fixed size of the end record; a comment of at most 65,535 bytes may follow it. */
const END_RECORD_BYTES = 22
const MAX_COMMENT_BYTES = 0xffff
/** General-purpose flag: the entry name is UTF-8. */
const UTF8_NAME = 0x800

/** One entry the central directory lists. */
export interface ZipDirectoryEntry {
  /** Entry name. */
  readonly name: string
  /** Compressed size, in bytes. */
  readonly size: number
  /** Declared uncompressed size, in bytes. */
  readonly originalSize: number
  /** ZIP compression method: 0 is stored, 8 is deflated. */
  readonly compression: number
  /** Position of the entry's local header in the archive. */
  readonly offset: number
}

/** Little-endian reads over the archive; a read outside it throws a RangeError. */
function reader(archive: Uint8Array) {
  const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength)
  return {
    u16: (at: number): number => view.getUint16(at, true),
    u32: (at: number): number => view.getUint32(at, true),
    u64: (at: number): number => Number(view.getBigUint64(at, true)),
  }
}

/**
 * List the entries of a ZIP archive in directory order.
 * @param archive - complete ZIP bytes.
 * @returns one record per central directory entry.
 * @throws {Error} when the bytes carry no end record, or a record the directory names is missing or cut short.
 */
export function readZipDirectory(archive: Uint8Array): ZipDirectoryEntry[] {
  const { u16, u32, u64 } = reader(archive)
  let end = archive.length - END_RECORD_BYTES
  const first = Math.max(0, end - MAX_COMMENT_BYTES)
  while (end >= first && u32(end) !== END_RECORD) end--
  if (end < first) throw new Error('the bytes carry no ZIP end record')
  let count = u16(end + 10)
  let at = u32(end + 16)
  // An archive with a ZIP64 end record announces it in a locator directly before the end record.
  const locator = end - 20
  if (locator >= 0 && u32(locator) === ZIP64_LOCATOR) {
    const record = u64(locator + 8)
    if (u32(record) !== ZIP64_END_RECORD) throw new Error('the ZIP64 end record is missing')
    count = u64(record + 32)
    at = u64(record + 48)
  }
  const entries: ZipDirectoryEntry[] = []
  for (let index = 0; index < count; index++) {
    if (u32(at) !== CENTRAL_HEADER) throw new Error(`directory record ${index} is missing`)
    const nameBytes = u16(at + 28)
    const extraBytes = u16(at + 30)
    const extra = at + 46 + nameBytes
    let size = u32(at + 20)
    let originalSize = u32(at + 24)
    let offset = u32(at + 42)
    for (let field = extra; field + 4 <= extra + extraBytes; field += 4 + u16(field + 2)) {
      if (u16(field) !== ZIP64_EXTRA) continue
      // The field holds only the values whose 32-bit fields are saturated, in this order.
      let value = field + 4
      if (originalSize === IN_ZIP64) { originalSize = u64(value); value += 8 }
      if (size === IN_ZIP64) { size = u64(value); value += 8 }
      if (offset === IN_ZIP64) offset = u64(value)
      break
    }
    const encoding = (u16(at + 8) & UTF8_NAME) === 0 ? 'latin1' : 'utf-8'
    entries.push({
      name: new TextDecoder(encoding).decode(archive.subarray(at + 46, extra)),
      size, originalSize, compression: u16(at + 10), offset,
    })
    at = extra + extraBytes + u16(at + 32)
  }
  return entries
}

/**
 * Locate the compressed bytes of one entry.
 * @param archive - complete ZIP bytes.
 * @param entry - directory record of the entry.
 * @returns a view of the entry's compressed bytes.
 * @throws {Error} when the entry's local header is missing or its data is cut short.
 */
export function zipEntryData(archive: Uint8Array, entry: ZipDirectoryEntry): Uint8Array {
  const { u16, u32 } = reader(archive)
  if (u32(entry.offset) !== LOCAL_HEADER) throw new Error(`${entry.name} has no local header`)
  const start = entry.offset + 30 + u16(entry.offset + 26) + u16(entry.offset + 28)
  const data = archive.subarray(start, start + entry.size)
  if (data.length !== entry.size) throw new Error(`${entry.name} is cut short`)
  return data
}
