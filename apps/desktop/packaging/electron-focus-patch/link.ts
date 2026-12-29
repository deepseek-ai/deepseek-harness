/**
 * Turn assembler objects into the committed stub constants.
 *
 * Only generate.ts and the regeneration test call these functions; the packaging build reads the
 * constants they produced. The macOS paths read Mach-O objects. The arm64 path fills each
 * placeholder with a branch or an address load into the pinned framework. The Windows path parses an
 * ml64 COFF object and links its code and unwind data at the end of Electron's .text.
 */
import { CAVE, CAVE_END, encodeBranch, FocusPatchError, WIN_X64_STUB_RVA, WIN_X64_TARGETS } from './patch.ts'

/** Arm64 targets referenced by the stubs' address-load placeholders, by register. */
const ARM64_ADDRESS_LOADS: readonly { symbol: string; target: number; register: number }[] = [
  ...['predispatch_delegate', 'predispatch_secondary_delegate', 'focus_delegate', 'route_delegate'].map(symbol => ({ symbol, target: 0x4EB9DB4, register: 11 })),
  ...([['stock_focus', 0x25D38D0], ['find_frame', 0x10D88C0], ['frame_widget', 0x1B1DA38], ['main_widget', 0x1B1DA38],
    ['set_page_focus', 0x1D42FEC], ['contents_focus', 0x25D6AEC], ['contents_for_frame', 0xBEA840],
    ['focused_tree', 0x1B1D740], ['top_level_view', 0x15B851C], ['cleanup_main_widget', 0x1B1DA38], ['cleanup_page_focus', 0x1D42FEC],
    ['release_capture', 0x2BE9E80]] as const).map(([symbol, target]) => ({ symbol, target, register: 16 })),
]
/** Arm64 placeholders that branch back into the framework after a stub returns control. */
const ARM64_CONTINUATIONS: readonly { symbol: string; target: number }[] = [
  { symbol: 'predispatch_continue', target: 0x4DB11B0 },
  { symbol: 'predispatch_secondary_continue', target: 0x4DB11F4 },
]

/** Mach-O stub instructions and named symbol values, including assembly-defined absolute addresses. */
export interface MacStubs {
  readonly bytes: Buffer
  readonly symbols: Readonly<Record<string, number>>
}

/** Linked x64 stubs ready to append as a new executable section. */
export interface WinX64Stubs {
  readonly bytes: Buffer
  readonly symbols: Readonly<Record<string, number>>
  readonly unwind: Buffer
}

/**
 * Read the assembled instructions and symbols from a single-architecture Mach-O object.
 * @param object - Output of the Apple assembler.
 * @param arch - CPU architecture expected in the object.
 * @returns instruction bytes, entry offsets, and absolute symbols declared by the assembly.
 */
export function readMacStubs(object: Buffer, arch: 'arm64' | 'x64'): MacStubs {
  const cpu = arch === 'arm64' ? 0x0100000c : 0x01000007
  if (object.readUInt32LE(0) !== 0xfeedfacf || object.readUInt32LE(4) !== cpu) {
    throw new FocusPatchError(`Expected a 64-bit ${arch} Mach-O object`)
  }
  const commandCount = object.readUInt32LE(16)
  let cursor = 32
  let text: { offset: number; size: number } | undefined
  let symtab: { symbolOffset: number; symbolCount: number; stringOffset: number } | undefined
  for (let index = 0; index < commandCount; index += 1) {
    const command = object.readUInt32LE(cursor)
    const size = object.readUInt32LE(cursor + 4)
    if (command === 0x19) {
      const sections = object.readUInt32LE(cursor + 64)
      for (let section = 0; section < sections; section += 1) {
        const at = cursor + 72 + section * 80
        const name = object.subarray(at, at + 16).toString('latin1').replace(/\0+$/, '')
        const segment = object.subarray(at + 16, at + 32).toString('latin1').replace(/\0+$/, '')
        if (name === '__text' && segment === '__TEXT') {
          if (object.readBigUInt64LE(at + 32) !== 0n) throw new FocusPatchError('Unexpected __text address')
          if (object.readUInt32LE(at + 60) !== 0) throw new FocusPatchError('Unresolved relocations in the stub text')
          text = { offset: object.readUInt32LE(at + 48), size: Number(object.readBigUInt64LE(at + 40)) }
        }
      }
    } else if (command === 0x2) {
      symtab = { symbolOffset: object.readUInt32LE(cursor + 8), symbolCount: object.readUInt32LE(cursor + 12),
        stringOffset: object.readUInt32LE(cursor + 16) }
    }
    cursor += size
  }
  if (text === undefined || symtab === undefined) throw new FocusPatchError('The object lacks __text or a symbol table')
  const symbols: Record<string, number> = {}
  for (let index = 0; index < symtab.symbolCount; index += 1) {
    const at = symtab.symbolOffset + index * 16
    const nameStart = symtab.stringOffset + object.readUInt32LE(at)
    const name = object.subarray(nameStart, object.indexOf(0, nameStart)).toString('latin1').replace(/^_/, '')
    // Assembler-local labels carry no routine and never resolve a placeholder.
    if (name === '' || name.startsWith('ltmp') || name.startsWith('L')) continue
    symbols[name] = Number(object.readBigUInt64LE(at + 8))
  }
  const bytes = Buffer.from(object.subarray(text.offset, text.offset + text.size))
  return { bytes, symbols }
}

/**
 * Fill the arm64 address and branch placeholders for the pinned framework.
 * @param object - Output of the arm64 assembler.
 * @returns instructions ready to copy into the framework and their named entry offsets.
 */
export function relocateArm64Stubs(object: Buffer): MacStubs {
  const { bytes, symbols } = readMacStubs(object, 'arm64')
  if (bytes.length > CAVE_END - CAVE) throw new FocusPatchError('Stub section exceeds the executable padding')
  for (const { symbol, target, register } of ARM64_ADDRESS_LOADS) writeAddressLoad(bytes, requireSymbol(symbols, symbol), target, register)
  for (const { symbol, target } of ARM64_CONTINUATIONS) {
    const offset = requireSymbol(symbols, symbol)
    bytes.writeUInt32LE(encodeBranch(CAVE + offset, target, false), offset)
  }
  return { bytes, symbols }
}

/**
 * Write an ADRP/ADD pair that loads a framework address.
 * @param data - stub bytes.
 * @param offset - placeholder offset inside the stubs.
 * @param target - framework address to load.
 * @param register - destination register.
 */
function writeAddressLoad(data: Buffer, offset: number, target: number, register: number): void {
  const page = Math.floor(target / 0x1000) - Math.floor((CAVE + offset) / 0x1000)
  if (page < -(1 << 20) || page >= (1 << 20)) throw new FocusPatchError(`Address target out of range at ${(CAVE + offset).toString(16)}`)
  data.writeUInt32LE((0x90000000 | ((page & 3) << 29) | (((page >> 2) & 0x7ffff) << 5) | register) >>> 0, offset)
  data.writeUInt32LE((0x91000000 | ((target & 0xfff) << 10) | (register << 5) | register) >>> 0, offset + 4)
}

/** @param symbols - symbol table. @param name - required symbol. @returns its offset. */
function requireSymbol(symbols: Readonly<Record<string, number>>, name: string): number {
  const value = symbols[name]
  if (value === undefined) throw new FocusPatchError(`The object lacks symbol ${name}`)
  return value
}

/**
 * Link an ml64 COFF object at the pinned .text extension using relative and image-relative relocations.
 * @param object - output of `ml64 /c`.
 * @returns the section payload, routine RVAs, and runtime-function records.
 */
export function linkWinX64Stubs(object: Buffer): WinX64Stubs {
  const machine = object.readUInt16LE(0)
  const count = object.readUInt16LE(2)
  const symbolOffset = object.readUInt32LE(8)
  const symbolCount = object.readUInt32LE(12)
  if (machine !== 0x8664 || object.readUInt16LE(16) !== 0 || count > 32) {
    throw new FocusPatchError('Expected a small x64 COFF object from ml64')
  }
  const stringsAt = symbolOffset + symbolCount * 18
  const stringsSize = object.readUInt32LE(stringsAt)
  const wanted = new Set(['.text$mn', '.xdata', '.pdata'])
  const sections = new Map<number, { name: string; data: Buffer; relocations: number; relocationCount: number; offset: number }>()
  for (let index = 1; index <= count; index += 1) {
    const at = 20 + (index - 1) * 40
    const name = object.subarray(at, at + 8).toString('latin1').replace(/\0+$/, '')
    const size = object.readUInt32LE(at + 16)
    const offset = object.readUInt32LE(at + 20)
    if (!wanted.has(name)) {
      if (size !== 0 && name !== '.debug$S') throw new FocusPatchError(`Unexpected COFF section ${name}`)
      continue
    }
    sections.set(index, { name, data: Buffer.from(object.subarray(offset, offset + size)),
      relocations: object.readUInt32LE(at + 24), relocationCount: object.readUInt16LE(at + 32), offset: 0 })
  }
  if ([...sections.values()].map(section => section.name).sort().join() !== [...wanted].sort().join()) {
    throw new FocusPatchError('Missing COFF code or unwind sections')
  }
  const symbols = new Map<number, { name: string; value: number; section: number }>()
  for (let index = 0; index < symbolCount;) {
    const at = symbolOffset + index * 18
    let name = object.subarray(at, at + 8).toString('latin1').replace(/\0+$/, '')
    if (object.readUInt32LE(at) === 0) {
      const start = stringsAt + object.readUInt32LE(at + 4)
      name = object.subarray(start, object.indexOf(0, start)).toString('latin1')
    }
    if (stringsSize < 4) throw new FocusPatchError('Invalid COFF string table')
    symbols.set(index, { name, value: object.readUInt32LE(at + 8), section: object.readInt16LE(at + 12) })
    index += object[at + 17]! + 1
  }
  let cursor = 0
  for (const section of sections.values()) {
    cursor = (cursor + 15) & ~15
    section.offset = cursor
    cursor += section.data.length
  }
  const address = (index: number): number => {
    const symbol = symbols.get(index)
    if (symbol === undefined) throw new FocusPatchError(`Unresolved COFF symbol ${index}`)
    const external = (WIN_X64_TARGETS as Readonly<Record<string, number>>)[symbol.name]
    if (symbol.section === 0 && external !== undefined) return external + symbol.value
    const section = sections.get(symbol.section)
    if (section === undefined) throw new FocusPatchError(`Unresolved COFF symbol ${symbol.name}`)
    return WIN_X64_STUB_RVA + section.offset + symbol.value
  }
  const payload = Buffer.alloc(cursor)
  for (const section of sections.values()) {
    for (let index = 0; index < section.relocationCount; index += 1) {
      const at = section.relocations + index * 10
      const offset = object.readUInt32LE(at)
      const target = address(object.readUInt32LE(at + 4)) + section.data.readInt32LE(offset)
      const kind = object.readUInt16LE(at + 8)
      if (kind === 4) section.data.writeInt32LE(target - (WIN_X64_STUB_RVA + section.offset + offset + 4), offset)
      else if (kind === 3) section.data.writeUInt32LE(target, offset)
      else throw new FocusPatchError(`Unsupported COFF relocation type ${kind}`)
    }
    section.data.copy(payload, section.offset)
  }
  const exported: Record<string, number> = {}
  for (const [index, symbol] of symbols) if (sections.has(symbol.section)) exported[symbol.name] = address(index)
  const unwind = [...sections.values()].find(section => section.name === '.pdata')!.data
  return { bytes: payload, symbols: exported, unwind }
}
