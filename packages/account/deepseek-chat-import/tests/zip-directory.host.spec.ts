import { strToU8, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { readZipDirectory, zipEntryData } from '../src/zip-directory.ts'
import { writtenZip } from './helpers/zip.ts'

const decode = (bytes: Uint8Array): string => new TextDecoder().decode(bytes)

describe('readZipDirectory', () => {
  it('lists the entries of an archive in directory order with the positions of their data', () => {
    const archive = zipSync({
      'manifest.json': [strToU8('{"export_format_version":3}'), { level: 0 }],
      'chat_sessions/a.json': [strToU8('compressible '.repeat(32)), { level: 9 }],
    })
    const entries = readZipDirectory(archive)
    expect(entries.map(entry => [entry.name, entry.originalSize, entry.compression])).toEqual([
      ['manifest.json', 27, 0], ['chat_sessions/a.json', 416, 8],
    ])
    expect(entries[0]?.size).toBe(27)
    expect(entries[1]?.size).toBeLessThan(416)
    // The stored entry's data is the entry itself; the deflated entry's data has its compressed size.
    expect(decode(zipEntryData(archive, entries[0]!))).toBe('{"export_format_version":3}')
    expect(zipEntryData(archive, entries[1]!).byteLength).toBe(entries[1]?.size)
  })

  it('lists an archive without entries, and one whose end record a comment follows', () => {
    expect(readZipDirectory(zipSync({}))).toEqual([])
    const archive = writtenZip([{ name: strToU8('a.txt'), data: strToU8('a') }], { comment: strToU8('exported by a test') })
    expect(readZipDirectory(archive).map(entry => entry.name)).toEqual(['a.txt'])
  })

  it('decodes a name as UTF-8 when the entry says so and as Latin-1 otherwise', () => {
    const archive = writtenZip([
      { name: strToU8('对话.json'), data: strToU8('{}'), utf8: true },
      { name: new Uint8Array([0x63, 0x61, 0x66, 0xe9]), data: strToU8('{}') },
    ])
    expect(readZipDirectory(archive).map(entry => entry.name)).toEqual(['对话.json', 'café'])
  })

  it('follows the ZIP64 end record to the directory', () => {
    const archive = writtenZip([
      { name: strToU8('a.txt'), data: strToU8('first') },
      { name: strToU8('b.txt'), data: strToU8('second') },
    ], { zip64: true })
    const entries = readZipDirectory(archive)
    expect(entries.map(entry => entry.name)).toEqual(['a.txt', 'b.txt'])
    expect(decode(zipEntryData(archive, entries[1]!))).toBe('second')
  })

  it('takes a size or position from the ZIP64 extra field when its 32-bit field is saturated', () => {
    const archive = writtenZip([
      { name: strToU8('plain.txt'), data: strToU8('plain'), otherExtra: true },
      { name: strToU8('position.txt'), data: strToU8('position'), zip64: 'offset', otherExtra: true },
      { name: strToU8('sizes.txt'), data: strToU8('sizes'), zip64: 'sizes' },
      { name: strToU8('all.txt'), data: strToU8('every value'), zip64: 'all' },
    ], { zip64: true })
    const entries = readZipDirectory(archive)
    expect(entries.map(entry => [entry.name, entry.size, entry.originalSize])).toEqual([
      ['plain.txt', 5, 5], ['position.txt', 8, 8], ['sizes.txt', 5, 5], ['all.txt', 11, 11],
    ])
    expect(entries.map(entry => decode(zipEntryData(archive, entry)))).toEqual(['plain', 'position', 'sizes', 'every value'])
  })

  it('rejects bytes without an end record', () => {
    expect(() => readZipDirectory(new Uint8Array(0))).toThrow('the bytes carry no ZIP end record')
    expect(() => readZipDirectory(strToU8('plain text that is longer than one end record'))).toThrow('the bytes carry no ZIP end record')
  })

  it('rejects a directory that lacks a record its end record counts, or that lies outside the bytes', () => {
    const archive = writtenZip([{ name: strToU8('a.txt'), data: strToU8('a') }])
    const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength)
    const end = archive.length - 22
    view.setUint16(end + 10, 2, true)
    expect(() => readZipDirectory(archive)).toThrow('directory record 1 is missing')
    view.setUint16(end + 10, 1, true)
    view.setUint32(end + 16, archive.length, true)
    expect(() => readZipDirectory(archive)).toThrow(RangeError)
  })

  it('rejects a ZIP64 locator that points at no ZIP64 end record', () => {
    const archive = writtenZip([{ name: strToU8('a.txt'), data: strToU8('a') }], { zip64: true })
    const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength)
    // The locator sits directly before the 22-byte end record; its record position starts at byte 8.
    view.setBigUint64(archive.length - 22 - 20 + 8, 0n, true)
    expect(() => readZipDirectory(archive)).toThrow('the ZIP64 end record is missing')
  })
})

describe('zipEntryData', () => {
  it('rejects an entry whose position holds no local header or whose data the archive cuts short', () => {
    const archive = writtenZip([{ name: strToU8('a.txt'), data: strToU8('abcdef') }])
    const [entry] = readZipDirectory(archive)
    expect(() => zipEntryData(archive, { ...entry!, offset: 4 })).toThrow('a.txt has no local header')
    expect(() => zipEntryData(archive, { ...entry!, size: archive.length })).toThrow('a.txt is cut short')
  })
})
