import { strToU8, zipSync } from 'fflate'
import type { Zippable } from 'fflate'
import { describe, expect, it } from 'vitest'
import { ExportSourceError, openExportArchive } from '../src/archive.ts'
import type { ExportArchive, ExportEntryInfo, ExportStreamHandler } from '../src/archive.ts'
import { archiveFile } from './helpers/staged.ts'
import { damagedZip, duplicateNameZip, misdeclaredZip, writtenZip } from './helpers/zip.ts'

const LIMIT = 1024
const live = (): AbortSignal => new AbortController().signal
const closed = (): Error => new Error('closed')
const decode = (bytes: Uint8Array | undefined): string | undefined => bytes === undefined ? undefined : new TextDecoder().decode(bytes)

/** Open archive bytes the way an import does: from a file. */
const openBytes = async (bytes: Uint8Array, limit = LIMIT, signal = live()): Promise<ExportArchive> =>
  openExportArchive(await archiveFile(bytes), limit, signal)

/** Records what a pass offered, accepted, and rejected. */
function recorder(select: (entry: ExportEntryInfo) => boolean = () => true) {
  const offered: string[] = []
  const delivered = new Map<string, Uint8Array>()
  const rejected: Array<{ readonly name: string; readonly oversized: boolean; readonly message: string }> = []
  const handler: ExportStreamHandler = {
    select: (entry) => {
      offered.push(entry.name)
      return select(entry)
    },
    entry: (entry, data) => {
      delivered.set(entry.name, data)
      return Promise.resolve()
    },
    reject: (entry, error) => {
      rejected.push({ name: entry.name, oversized: error.oversized, message: error.message })
    },
  }
  return { handler, offered, delivered, rejected }
}

/** A ZIP holding one conversation file and a manifest. */
const conversationZip = (): Uint8Array => zipSync({
  'manifest.json': strToU8('{"export_format_version":3}'),
  'chat_sessions/a.json': strToU8('{"id":"a"}'),
  'chat_sessions/b.json': strToU8('{"id":"b"}'),
  'chat_sessions/a_files/img-1-x.png': new Uint8Array([1, 2, 3]),
})

/** Run one pass and return what it recorded. */
async function pass(archive: ExportArchive, select?: (entry: ExportEntryInfo) => boolean) {
  const record = recorder(select)
  await archive.stream(record.handler, live())
  return record
}

describe('openExportArchive', () => {
  it('rejects a file that is not a ZIP archive', async () => {
    await expect(openBytes(strToU8('plain text')))
      .rejects.toThrow(new ExportSourceError('unreadable-archive', 'the uploaded file is not a readable ZIP archive'))
    // The failure is one coded class; the category the browser reads is its `reason`.
    await expect(openBytes(strToU8('plain text')))
      .rejects.toMatchObject({ name: 'ExportSourceError', code: 'CHAT_IMPORT_FAILED', reason: 'unreadable-archive' })
  })

  it('rejects an archive that lists two entries under one name before any pass starts', async () => {
    const archive = duplicateNameZip({
      'chat_sessions/a.json': strToU8('{"id":"a"}'),
      'chat_sessions/b.json': strToU8('{"id":"b"}'),
    }, 'chat_sessions/a.json', 'chat_sessions/b.json')
    await expect(openBytes(archive))
      .rejects.toThrow(new ExportSourceError('unreadable-archive', 'the archive has more than one entry named chat_sessions/a.json'))
  })

  it('rejects an archive whose directory gives a stored entry two different sizes', async () => {
    // A stored entry is copied by its compressed size: declaring 16 bytes would otherwise let 1 KiB through.
    const archive = misdeclaredZip({ 'chat_sessions/a.json': [new Uint8Array(LIMIT), { level: 0 }] }, 'chat_sessions/a.json', 16)
    await expect(openBytes(archive))
      .rejects.toThrow(new ExportSourceError('unreadable-archive', 'the uploaded file is not a readable ZIP archive'))
  })

  it('reads one entry by name and reports a missing one', async () => {
    const archive = await openBytes(conversationZip())
    expect(decode(await archive.read('manifest.json', live()))).toBe('{"export_format_version":3}')
    expect([...await archive.read('chat_sessions/a_files/img-1-x.png', live()) ?? []]).toEqual([1, 2, 3])
    expect(await archive.read('missing.png', live())).toBeUndefined()
  })

  it('reads a stored entry and an entry that inflates in several chunks by name', async () => {
    const text = 'compressible '.repeat(50_000)
    const archive = await openBytes(zipSync({
      'chat_sessions/a_files/photo.jpg': [new Uint8Array([9, 8, 7]), { level: 0 }],
      'chat_sessions/big.json': [strToU8(text), { level: 9 }],
    }), 1024 * 1024)
    expect([...await archive.read('chat_sessions/a_files/photo.jpg', live()) ?? []]).toEqual([9, 8, 7])
    expect(decode(await archive.read('chat_sessions/big.json', live()))).toBe(text)
  })

  it('reports an entry that yields more or fewer bytes than it declares as damaged', async () => {
    const more = await openBytes(misdeclaredZip({ 'chat_sessions/a.json': [new Uint8Array(LIMIT * 64), { level: 9 }] }, 'chat_sessions/a.json', 16))
    await expect(more.read('chat_sessions/a.json', live())).rejects.toMatchObject({
      name: 'ExportEntryError', code: 'CHAT_IMPORT_ENTRY_CORRUPT', oversized: false, message: 'chat_sessions/a.json cannot be decompressed',
    })
    const fewer = await openBytes(misdeclaredZip({ 'chat_sessions/a.json': [new Uint8Array(16), { level: 9 }] }, 'chat_sessions/a.json', LIMIT))
    await expect(fewer.read('chat_sessions/a.json', live())).rejects.toMatchObject({
      name: 'ExportEntryError', oversized: false, message: 'chat_sessions/a.json cannot be decompressed',
    })
  })

  it('reports a damaged entry when it is read by name', async () => {
    const archive = await openBytes(damagedZip({ 'chat_sessions/a.json': strToU8('{"id":"a"}') }, 'chat_sessions/a.json'))
    await expect(archive.read('chat_sessions/a.json', live())).rejects.toMatchObject({
      name: 'ExportEntryError', oversized: false, message: 'chat_sessions/a.json cannot be decompressed',
    })
  })

  it('reports an entry whose compression method it cannot read, or whose data position holds no entry', async () => {
    const unknown = await openBytes(writtenZip([{ name: strToU8('a.json'), data: strToU8('{}'), method: 99 }]))
    await expect(unknown.read('a.json', live())).rejects.toMatchObject({ name: 'ExportEntryError', message: 'a.json cannot be decompressed' })
    const bytes = writtenZip([{ name: strToU8('a.json'), data: strToU8('{}') }])
    // The directory record's position field, 42 bytes into the record, names a place without a local header.
    const record = Buffer.from(bytes).indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]))
    new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).setUint32(record + 42, 4, true)
    const misplaced = await openBytes(bytes)
    await expect(misplaced.read('a.json', live())).rejects.toMatchObject({ name: 'ExportEntryError', message: 'a.json cannot be decompressed' })
  })

  it('reads an archive whose directory is given by ZIP64 records', async () => {
    const archive = await openBytes(writtenZip([
      { name: strToU8('manifest.json'), data: strToU8('{"export_format_version":3}') },
      { name: strToU8('chat_session_index.json'), data: strToU8('[]'), zip64: true },
    ], { zip64: true }))
    expect(decode(await archive.read('chat_session_index.json', live()))).toBe('[]')
    const record = await pass(archive)
    expect(record.offered).toEqual(['manifest.json', 'chat_session_index.json'])
    expect(decode(record.delivered.get('manifest.json'))).toBe('{"export_format_version":3}')
  })

  it('refuses an oversized entry before reading it', async () => {
    const bomb = zipSync({ 'chat_sessions/bomb.json': [new Uint8Array(LIMIT * 64), { level: 9 }] })
    expect(bomb.byteLength).toBeLessThan(LIMIT)
    const archive = await openBytes(bomb)
    await expect(archive.read('chat_sessions/bomb.json', live())).rejects.toMatchObject({
      name: 'ExportEntryError', code: 'CHAT_IMPORT_ENTRY_TOO_LARGE', oversized: true,
      message: `chat_sessions/bomb.json declares ${LIMIT * 64} uncompressed bytes, more than the ${LIMIT}-byte entry limit`,
    })
  })
})

describe('ExportArchive.stream', () => {
  it('visits every entry in directory order and reads only the selected ones', async () => {
    const archive = await openBytes(conversationZip())
    const record = await pass(archive, entry => entry.name.startsWith('chat_sessions/') && entry.name.endsWith('.json'))
    expect(record.offered).toEqual(['manifest.json', 'chat_sessions/a.json', 'chat_sessions/b.json', 'chat_sessions/a_files/img-1-x.png'])
    expect([...record.delivered.keys()]).toEqual(['chat_sessions/a.json', 'chat_sessions/b.json'])
    expect(decode(record.delivered.get('chat_sessions/b.json'))).toBe('{"id":"b"}')
    expect(record.rejected).toEqual([])
  })

  it('reports an entry whose declared uncompressed size exceeds the limit without offering it', async () => {
    const archive = await openBytes(zipSync({
      'manifest.json': strToU8('{"export_format_version":3}'),
      'chat_sessions/bomb.json': [new Uint8Array(LIMIT * 64), { level: 9 }],
    }))
    const record = await pass(archive)
    expect(record.rejected).toEqual([{
      name: 'chat_sessions/bomb.json', oversized: true,
      message: `chat_sessions/bomb.json declares ${LIMIT * 64} uncompressed bytes, more than the ${LIMIT}-byte entry limit`,
    }])
    expect(record.offered).toEqual(['manifest.json'])
    expect([...record.delivered.keys()]).toEqual(['manifest.json'])
  })

  it('reports an entry that yields more bytes than it declares as damaged, without delivering it', async () => {
    // The central directory declares 16 bytes; the deflated data inflates to 64 KiB.
    const archive = await openBytes(
      misdeclaredZip({ 'chat_sessions/big.json': [new Uint8Array(LIMIT * 64), { level: 9 }] }, 'chat_sessions/big.json', 16))
    const record = await pass(archive)
    expect(record.rejected).toEqual([{
      name: 'chat_sessions/big.json', oversized: false, message: 'chat_sessions/big.json cannot be decompressed',
    }])
    expect(record.delivered.size).toBe(0)
  })

  it('reports a damaged entry and keeps reading the entries after it', async () => {
    const archive = await openBytes(damagedZip({
      'manifest.json': strToU8('{"export_format_version":3}'),
      'chat_sessions/a.json': strToU8('{"id":"a"}'),
      'chat_sessions/b.json': strToU8('{"id":"b"}'),
    }, 'chat_sessions/a.json'))
    const record = await pass(archive)
    expect(record.rejected).toEqual([{ name: 'chat_sessions/a.json', oversized: false, message: 'chat_sessions/a.json cannot be decompressed' }])
    expect(decode(record.delivered.get('chat_sessions/b.json'))).toBe('{"id":"b"}')
  })

  it('delivers an empty entry as no bytes, and nothing from an archive without entries', async () => {
    const record = await pass(await openBytes(zipSync({ 'chat_sessions/empty.json': new Uint8Array(0) })))
    expect([...record.delivered.get('chat_sessions/empty.json') ?? [1]]).toEqual([])
    const none = await pass(await openBytes(zipSync({})))
    expect(none.offered).toEqual([])
    expect(none.rejected).toEqual([])
  })

  it('keeps a ZIP that stores entries without compression readable', async () => {
    const entries: Zippable = { 'chat_sessions/a.json': [strToU8('stored'), { level: 0 }] }
    const record = await pass(await openBytes(zipSync(entries)))
    expect(decode(record.delivered.get('chat_sessions/a.json'))).toBe('stored')
  })
})

describe('cancellation', () => {
  it('stops opening before and while the directory is read', async () => {
    await expect(openBytes(zipSync({}), LIMIT, AbortSignal.abort(closed()))).rejects.toThrow('closed')
    const fd = await archiveFile(conversationZip())
    const controller = new AbortController()
    const opening = openExportArchive(fd, LIMIT, controller.signal)
    controller.abort(closed())
    await expect(opening).rejects.toThrow('closed')
  })

  it('stops a by-name read before it starts and while it is in flight', async () => {
    const archive = await openBytes(zipSync({ 'chat_sessions/big.json': strToU8('x'.repeat(600_000)) }), 1024 * 1024)
    await expect(archive.read('chat_sessions/big.json', AbortSignal.abort(closed()))).rejects.toThrow('closed')
    const controller = new AbortController()
    const reading = archive.read('chat_sessions/big.json', controller.signal)
    controller.abort(closed())
    await expect(reading).rejects.toThrow('closed')
  })

  it('stops a pass before it starts, while an entry is read, and after an entry is handled', async () => {
    const archive = await openBytes(zipSync({ 'chat_sessions/a.json': strToU8('{"id":"a"}') }))
    await expect(archive.stream(recorder().handler, AbortSignal.abort(closed()))).rejects.toThrow('closed')
    // Aborting when the entry is selected stops its read; the pass reports the cancellation, not a damaged entry.
    const selecting = new AbortController()
    const selected = recorder(() => {
      selecting.abort(closed())
      return true
    })
    await expect(archive.stream(selected.handler, selecting.signal)).rejects.toThrow('closed')
    expect(selected.rejected).toEqual([])
    const handling = new AbortController()
    const record = recorder()
    const cancelling: ExportStreamHandler = {
      ...record.handler,
      entry: (entry, data) => {
        handling.abort(closed())
        return record.handler.entry(entry, data)
      },
    }
    await expect(archive.stream(cancelling, handling.signal)).rejects.toThrow('closed')
  })
})
