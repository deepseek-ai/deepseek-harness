/**
 * Apply the DSH focus patch to a prepared Electron distribution.
 *
 * The patch replaces native focus routing so an embedded guest receives page focus without
 * moving window focus. It is pinned to one Electron release: every supported image is rejected
 * unless its digest, layout, and original instructions match, so an unrefreshed upgrade fails
 * the build instead of shipping an unpatched runtime.
 */
import { createHash } from 'node:crypto'
import { readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { ARM64_STUB_BYTES, ARM64_STUB_SYMBOLS, MAC_X64_STUB_ADDRESS, MAC_X64_STUB_BYTES, MAC_X64_STUB_SYMBOLS,
  LINUX_X64_STUB_ADDRESS, LINUX_X64_STUB_BYTES, LINUX_X64_STUB_SYMBOLS,
  WIN_X64_STUB_BYTES, WIN_X64_STUB_SYMBOLS, WIN_X64_STUB_UNWIND }
  from './stubs.generated.ts'

/** Electron release the pinned digests, offsets, and instructions belong to. */
export const PATCHED_ELECTRON_VERSION = '44.11.5'

/** A patch target the build cannot produce yet, reported instead of silently shipping an unpatched runtime. */
export class UnsupportedFocusPatchTarget extends Error {
  override readonly name = 'UnsupportedFocusPatchTarget'
}

/** Structural failure while patching; never returned for a supported image. */
export class FocusPatchError extends Error {
  override readonly name = 'FocusPatchError'
}

const SHA256_ARM64 = 'c2cd57a4ea5f57797223621b09e3eaad984e9740bd38dced688c6be23a8e859b'
const SHA256_WIN_X64 = '376ad076899379c865fbcd28f45087f03b46a823ce1f66376df776e1f0244dd6'
const SHA256_MAC_X64 = 'ba14b7ee8e87133f06b3ea8975643ad0ddc85dccd565454ddd1a4163f15bd79d'
const SHA256_LINUX_X64 = '25ab04dfd586b5061ff2250fcb5f587764e0327f263e34111e14733f5b4fd149'
const MAC_FRAMEWORK = 'Electron.app/Contents/Frameworks/Electron Framework.framework/Versions/A/Electron Framework'

/** Pinned arm64 layout value, exposed for the synthetic-image tests. */
export const CAVE = 0xB726000
/** Pinned arm64 layout value, exposed for the synthetic-image tests. */
export const CAVE_END = 0xB728000
const FOCUS = 0x25D38D0
const CONTENTS_FOCUS = 0x25D6AEC
const NOP = 0xD503201F
// CDP input can focus a guest while emulation is off. Disable must always request false,
// and SetFocusEmulationEnabled may skip only a repeated true (old & requested).
const ARM64_FOCUS_TEARDOWN = [
  { site: 0x4AE2870, before: 0x34000168, after: NOP }, // Disable: fall through to the setter.
  { site: 0x4AE6674, before: 0x6B01011F, after: 0x6A01011F }, // tst w8, w1
  { site: 0x4AE6678, before: 0x540000C1, after: 0x540000C0 }, // b.eq to the update path
] as const
/** Pinned arm64 input-focus call sites, exposed for the synthetic-image tests. */
export const FOCUS_SITES: readonly number[] = [0x4AF0098, 0x4AF0340, 0x4AF0510, 0x4AF20DC, 0x4AF22B4, 0x4AF3EB8]
/** Pinned arm64 layout value, exposed for the synthetic-image tests. */
export const BRING_TO_FRONT = 0x4B19CF8
/** Sites whose original instruction is checked, then redirected to a stub. */
const ARM64_SITES: readonly { site: number; before: number; symbol: string; link: boolean }[] = [
  { site: 0x4DB11AC, before: 0xAA0003E8, symbol: 'predispatch', link: false },
  { site: 0x4DB11F0, before: 0xAA0003E8, symbol: 'predispatch_secondary', link: false },
  // Input.dispatchKeyEvent, Input.insertText and Input.imeSetComposition select a widget here.
  ...[0x4AEFCD0, 0x4AF02F8, 0x4AF04A8].map(site => ({
    site, before: 0xD63F0100, symbol: 'input_route', link: true,
  })),
  { site: 0x4AE66A0, before: encodeBranch(0x4AE66A0, 0x2BE9E80, true), symbol: 'stop_emulation', link: true },
]

/** First 16-byte aligned RVA after the pinned Windows .text instructions. */
export const WIN_X64_STUB_RVA = 0xB798150
const WIN_FOCUS = 0x62589B0
/** RVA of every Electron routine or import slot the x64 stubs reference. */
export const WIN_X64_TARGETS = {
  focus_owning: 0x63884A0,
  stock_focus: WIN_FOCUS,
  contents_focus: 0x17D2210,
  frame_widget: 0x11BA040,
  set_page_focus: 0x1376170,
  find_frame: 0x3768E0,
  contents_for_frame: 0x3E4810,
  focused_tree: 0x11B9880,
  top_level_view: 0xE46470,
  release_capture: 0x3987150,
  predispatch_continue: 0x17D0B0A,
  guard_dispatch: 0xE29D608,
} as const
const WIN_FOCUS_SITES: readonly number[] = [0x5F33BFA, 0x5F33FB8, 0x5F34215, 0x5F369B3, 0x5F36BF6, 0x5F39157]
const FILE_ALIGNMENT = 0x200

/**
 * Encode one Arm64 B or BL.
 * @param site - address of the instruction.
 * @param target - branch destination.
 * @param link - whether to emit BL.
 * @returns the unsigned instruction word.
 */
export function encodeBranch(site: number, target: number, link: boolean): number {
  const delta = target - site
  if (delta % 4 !== 0 || delta < -(1 << 27) || delta >= (1 << 27)) {
    throw new FocusPatchError(`Branch target out of range at ${site.toString(16)}`)
  }
  // Bitwise operators yield signed 32-bit values; instruction words compare as unsigned.
  return ((link ? 0x94000000 : 0x14000000) | ((delta >> 2) & 0x3ffffff)) >>> 0
}

/** One PE section table entry. */
export interface Section {
  readonly name: string
  readonly rva: number
  readonly virtualSize: number
  readonly offset: number
  readonly rawSize: number
  readonly flags: number
}

/** Parsed PE32+ headers needed to map and extend the image. */
export interface PortableExecutable {
  readonly peOffset: number
  readonly optionalOffset: number
  readonly tableOffset: number
  readonly sectionCount: number
  readonly imageSize: number
  readonly headersSize: number
  readonly sections: readonly Section[]
}

/**
 * Parse the PE32+ layout the patch requires.
 * @param raw - complete executable image.
 * @returns the headers and file-backed sections.
 */
export function parsePortableExecutable(raw: Buffer): PortableExecutable {
  if (raw.subarray(0, 2).toString('latin1') !== 'MZ') throw new FocusPatchError('Expected an MZ executable')
  const peOffset = raw.readUInt32LE(0x3c)
  if (raw.subarray(peOffset, peOffset + 4).toString('latin1') !== 'PE\0\0') {
    throw new FocusPatchError('Expected a PE signature')
  }
  const machine = raw.readUInt16LE(peOffset + 4)
  const sectionCount = raw.readUInt16LE(peOffset + 6)
  const optionalSize = raw.readUInt16LE(peOffset + 20)
  const optionalOffset = peOffset + 24
  const magic = raw.readUInt16LE(optionalOffset)
  if (machine !== 0x8664 || magic !== 0x20b || optionalSize !== 240 || sectionCount < 1 || sectionCount > 96) {
    throw new FocusPatchError('Expected an x64 PE32+ executable with standard data directories')
  }
  const sectionAlignment = raw.readUInt32LE(optionalOffset + 32)
  const fileAlignment = raw.readUInt32LE(optionalOffset + 36)
  const imageSize = raw.readUInt32LE(optionalOffset + 56)
  const headersSize = raw.readUInt32LE(optionalOffset + 60)
  if (sectionAlignment !== 0x1000 || fileAlignment !== FILE_ALIGNMENT) {
    throw new FocusPatchError('Unexpected PE section/file alignment')
  }
  const tableOffset = optionalOffset + optionalSize
  if (tableOffset + sectionCount * 40 > headersSize || headersSize > raw.length) {
    throw new FocusPatchError('PE section headers exceed SizeOfHeaders')
  }
  const sections: Section[] = []
  for (let index = 0; index < sectionCount; index += 1) {
    const at = tableOffset + index * 40
    const name = raw.subarray(at, at + 8).toString('latin1').replace(/\0+$/, '')
    const virtualSize = raw.readUInt32LE(at + 8)
    const rva = raw.readUInt32LE(at + 12)
    const rawSize = raw.readUInt32LE(at + 16)
    const offset = raw.readUInt32LE(at + 20)
    const flags = raw.readUInt32LE(at + 36)
    if (offset + rawSize > raw.length || rva + virtualSize > imageSize) {
      throw new FocusPatchError(`PE section ${JSON.stringify(name)} exceeds the image`)
    }
    if (rawSize !== 0 && (offset < headersSize || offset % FILE_ALIGNMENT !== 0 || rawSize % FILE_ALIGNMENT !== 0)) {
      throw new FocusPatchError(`PE section ${JSON.stringify(name)} has invalid file alignment`)
    }
    sections.push({ name, rva, virtualSize, offset, rawSize, flags })
  }
  const ordered = [...sections].sort((left, right) => left.rva - right.rva)
  for (let index = 1; index < ordered.length; index += 1) {
    const previous = ordered[index - 1]!
    if (previous.rva + Math.max(previous.virtualSize, previous.rawSize) > ordered[index]!.rva) {
      throw new FocusPatchError('Overlapping PE virtual sections')
    }
  }
  return { peOffset, optionalOffset, tableOffset, sectionCount, imageSize, headersSize, sections }
}

/**
 * Map an RVA range to one file-backed section.
 * @param image - parsed headers.
 * @param rva - first virtual address of the range.
 * @param size - length of the range in bytes.
 * @returns the file offset of the range start.
 */
export function mapRva(image: PortableExecutable, rva: number, size = 1): number {
  if (size < 1) throw new FocusPatchError('The mapped range must be nonempty')
  for (const section of image.sections) {
    if (section.rva <= rva && rva + size <= section.rva + section.rawSize) return section.offset + rva - section.rva
  }
  throw new FocusPatchError(`RVA range ${rva.toString(16)}+${size.toString(16)} is not file-backed`)
}

/** @param value - byte count. @param alignment - power of two. @returns the value rounded up. */
function align(value: number, alignment: number): number {
  return (value + alignment - 1) & -alignment
}

/** Digest one buffer as lowercase hex. @param raw - bytes to hash. @returns the SHA-256 hex digest. */
function digest(raw: Buffer): string {
  return createHash('sha256').update(raw).digest('hex')
}

/** One Arm64 hook: an instruction that must read as written before it is replaced. */
function arm64Hooks(): readonly { site: number; before: number; bytes: number; symbol: string; link: boolean }[] {
  const focusHooks = FOCUS_SITES.map(site => ({ site, before: encodeBranch(site, FOCUS, true), bytes: 4, symbol: 'input_focus', link: true }))
  const siteHooks = ARM64_SITES.map(({ site, before, symbol, link }) => ({ site, before, bytes: 4, symbol, link }))
  return [...focusHooks, ...siteHooks]
}

/** The four instructions PageHandler::BringToFront executes before focusing the target. */
function arm64BringToFront(): readonly number[] {
  return [0xF940E688, 0xB5000108, 0xAA1403E0, encodeBranch(BRING_TO_FRONT + 12, CONTENTS_FOCUS, true)]
}

/**
 * Reject a framework whose padding or hook instructions differ from the pinned release.
 * The digest check already rules this out for real input; this check names the changed site.
 * @param raw - framework bytes; only the padding and hook sites are read.
 */
export function checkArm64Instructions(raw: Arm64View): void {
  if (raw.length < CAVE_END) throw new FocusPatchError('The framework is shorter than its executable padding')
  if (raw.subarray(CAVE, CAVE + ARM64_STUB_BYTES.length).some(byte => byte !== 0)) {
    throw new FocusPatchError('Expected zero-filled executable padding')
  }
  for (const { site, word } of arm64HookWords()) {
    if (raw.readUInt32LE(site) !== word) {
      throw new FocusPatchError(`Unexpected original instruction at ${site.toString(16)}`)
    }
  }
}

/** Read-only framework access the instruction check needs; a Buffer satisfies it. */
export interface Arm64View {
  readonly length: number
  readUInt32LE(offset: number): number
  subarray(start: number, end: number): Uint8Array
}

/** Every pinned arm64 hook word, exposed so tests can build a matching sparse view. */
export function arm64HookWords(): readonly { readonly site: number; readonly word: number }[] {
  return [...arm64Hooks().map(({ site, before }) => ({ site, word: before })),
    ...ARM64_FOCUS_TEARDOWN.map(({ site, before }) => ({ site, word: before })),
    ...arm64BringToFront().map((word, index) => ({ site: BRING_TO_FRONT + index * 4, word }))]
}

/**
 * Return the patched arm64 framework.
 * @param raw - the pinned original framework.
 * @returns the patched framework bytes.
 */
export function patchArm64Framework(raw: Buffer): Buffer {
  if (digest(raw) !== SHA256_ARM64) {
    throw new FocusPatchError(`Requires the exact original Electron ${PATCHED_ELECTRON_VERSION} arm64 framework`)
  }
  checkArm64Instructions(raw)
  const patched = Buffer.from(raw)
  ARM64_STUB_BYTES.copy(patched, CAVE)
  for (const { site, after } of ARM64_FOCUS_TEARDOWN) patched.writeUInt32LE(after, site)
  for (const hook of arm64Hooks()) {
    const offset = ARM64_STUB_SYMBOLS[hook.symbol]
    if (offset === undefined) throw new FocusPatchError(`Unknown stub symbol ${hook.symbol}`)
    patched.writeUInt32LE(encodeBranch(hook.site, CAVE + offset, hook.link), hook.site)
  }
  patched.writeUInt32LE(encodeBranch(BRING_TO_FRONT, CAVE + symbolOffset('bring_to_front'), true), BRING_TO_FRONT)
  for (let index = 1; index < 4; index += 1) patched.writeUInt32LE(NOP, BRING_TO_FRONT + index * 4)
  return patched
}

/** @param name - stub routine name. @returns its byte offset inside the arm64 stub blob. */
function symbolOffset(name: string): number {
  const offset = ARM64_STUB_SYMBOLS[name]
  if (offset === undefined) throw new FocusPatchError(`Unknown stub symbol ${name}`)
  return offset
}

type X64Hook = {
  readonly site: number
  readonly expected: Buffer
} & ({ readonly symbol: string; readonly call: boolean } | { readonly replacement: Buffer })

interface SysVX64Image {
  readonly focus: number
  readonly focusSites: readonly number[]
  readonly predispatch: number
  readonly secondary: number
  readonly routes: readonly number[]
  readonly disable: number
  readonly setter: number
  readonly release: number
  readonly releaseCapture: number
  readonly bringToFront: number
  readonly contentsFocus: number
  readonly fileBias: number
  readonly padding: number
  readonly paddingEnd: number
  readonly address: number
  readonly bytes: Buffer
  readonly symbols: Readonly<Record<string, number>>
}

const MAC_X64: SysVX64Image = {
  focus: 0x281C3F0,
  focusSites: [0x5514218, 0x5514501, 0x5514718, 0x551692E, 0x5516B01, 0x5518CF9],
  predispatch: 0x5808A20, secondary: 0x5808A60,
  routes: [0x5513E39, 0x55144B5, 0x551468C],
  disable: 0x5504C3D, setter: 0x5509290, release: 0x55092A9, releaseCapture: 0x308B2F0,
  bringToFront: 0x55451AD, contentsFocus: 0x281FB20,
  fileBias: 0, padding: 0, paddingEnd: 0xC6CD000,
  address: MAC_X64_STUB_ADDRESS, bytes: MAC_X64_STUB_BYTES, symbols: MAC_X64_STUB_SYMBOLS,
}

const LINUX_X64: SysVX64Image = {
  focus: 0x85FFF20,
  focusSites: [0x83563E9, 0x83566F2, 0x8356919, 0x8358A4E, 0x8358C21, 0x835AE19],
  predispatch: 0x8603420, secondary: 0x8603460,
  routes: [0x8356056, 0x8356695, 0x835687C],
  disable: 0x83477CD, setter: 0x834BCD0, release: 0x834BCE9, releaseCapture: 0x62CBCB0,
  bringToFront: 0x8385E8D, contentsFocus: 0x5D31390,
  // All sites lie in the pinned executable PT_LOAD (p_vaddr 0x340D000, p_offset 0x340C000).
  fileBias: 0x1000, padding: 0xCC, paddingEnd: 0x5E44000,
  address: LINUX_X64_STUB_ADDRESS, bytes: LINUX_X64_STUB_BYTES, symbols: LINUX_X64_STUB_SYMBOLS,
}

function sysvX64Hooks(image: SysVX64Image): readonly X64Hook[] {
  const prologue = Buffer.from('554889e54889f8', 'hex')
  const outerContents = Buffer.from('498b86c80100004885c075124c89f7', 'hex')
  return [
    ...image.focusSites.map(site => ({
      site, expected: encodeX64Branch(site, image.focus, true), symbol: 'input_focus', call: true,
    })),
    { site: image.predispatch, expected: prologue, symbol: 'predispatch', call: false },
    { site: image.secondary, expected: prologue, symbol: 'predispatch_secondary', call: false },
    // Input.dispatchKeyEvent, Input.insertText and Input.imeSetComposition select a widget here.
    ...image.routes.map(site => ({
      site, expected: Buffer.from('ff9008010000', 'hex'), symbol: 'input_route', call: true,
    })),
    // Disable always calls the setter. TEST [rsi+0x51], dl / JNE skips only a repeated enable.
    { site: image.disable, expected: Buffer.from('752c', 'hex'), replacement: Buffer.from('9090', 'hex') },
    { site: image.setter, expected: Buffer.from('3856517419', 'hex'), replacement: Buffer.from('8456517519', 'hex') },
    { site: image.release, expected: encodeX64Branch(image.release, image.releaseCapture, true), symbol: 'stop_emulation', call: true },
    { site: image.bringToFront, symbol: 'bring_to_front', call: true, expected: Buffer.concat([
      outerContents, encodeX64Branch(image.bringToFront + outerContents.length, image.contentsFocus, true),
    ]) },
  ]
}

function patchSysVX64(raw: Buffer, image: SysVX64Image): Buffer {
  const { address, bytes, fileBias, padding, paddingEnd, symbols } = image
  const offset = address - fileBias
  if (address + bytes.length > paddingEnd || raw.subarray(offset, offset + bytes.length).some(byte => byte !== padding)) {
    throw new FocusPatchError('Unexpected x64 executable padding')
  }
  const patched = Buffer.from(raw)
  for (const hook of sysvX64Hooks(image)) {
    const site = hook.site - fileBias
    if (!raw.subarray(site, site + hook.expected.length).equals(hook.expected)) {
      throw new FocusPatchError(`Unexpected original instruction at ${hook.site.toString(16)}`)
    }
    writeX64Hook(patched, hook, site, address, symbols)
  }
  bytes.copy(patched, offset)
  return patched
}

/**
 * Patch the Intel macOS framework at its file-backed __TEXT addresses.
 * @param raw - Original framework extracted from the pinned darwin-x64 distribution.
 * @returns the patched Mach-O bytes before code signing.
 */
export function patchMacX64Framework(raw: Buffer): Buffer {
  if (digest(raw) !== SHA256_MAC_X64) {
    throw new FocusPatchError(`Requires the exact original Electron ${PATCHED_ELECTRON_VERSION} macOS x64 framework`)
  }
  return patchSysVX64(raw, MAC_X64)
}

function patchLinuxX64Executable(raw: Buffer): Buffer {
  if (digest(raw) !== SHA256_LINUX_X64) {
    throw new FocusPatchError(`Requires the exact original Electron ${PATCHED_ELECTRON_VERSION} Linux x64 executable`)
  }
  return patchSysVX64(raw, LINUX_X64)
}

/** One Windows hook: original bytes, the replacement length, and the stub it calls. */
function winHooks(): readonly X64Hook[] {
  const focus = WIN_FOCUS_SITES.map(site => ({
    site, expected: encodeX64Branch(site, WIN_FOCUS, true), symbol: 'input_focus', call: true,
  }))
  return [...focus, { site: 0x17D0B00, expected: Buffer.from('4989c8488b8980000000', 'hex'), symbol: 'predispatch', call: false },
    // Input.dispatchKeyEvent, Input.insertText and Input.imeSetComposition call the same CFG slot.
    { site: 0x5F336DE, expected: Buffer.from('ff15249f3608', 'hex'), symbol: 'input_route', call: true },
    { site: 0x5F33F5C, expected: Buffer.from('ff15a6963608', 'hex'), symbol: 'input_route', call: true },
    { site: 0x5F341A5, expected: Buffer.from('ff155d943608', 'hex'), symbol: 'input_route', call: true },
    // Disable always calls the setter. TEST [rcx+0x29], r8b / JNE skips only a repeated enable.
    { site: 0x5F23A6C, expected: Buffer.from('7530', 'hex'), replacement: Buffer.from('9090', 'hex') },
    { site: 0x5F283D9, expected: Buffer.from('44384129741b', 'hex'), replacement: Buffer.from('44844129751b', 'hex') },
    { site: 0x5F283F5, expected: encodeX64Branch(0x5F283F5, WIN_X64_TARGETS.release_capture, true), symbol: 'stop_emulation', call: true },
    // PageHandler::BringToFront keeps Activate(), then focuses the target without walking into its embedder.
    { site: 0x5F67EBD, expected: Buffer.from('488b87e80100004885c0751f4889f9e83fa386fb', 'hex'), symbol: 'bring_to_front', call: true }]
}

/**
 * Encode one x64 rel32 call or jump.
 * @param site - RVA of the patched instruction.
 * @param target - RVA of the destination.
 * @param call - whether to emit a call instead of a jump.
 * @returns the five replacement bytes.
 */
export function encodeX64Branch(site: number, target: number, call: boolean): Buffer {
  const delta = target - site - 5
  if (delta < -(2 ** 31) || delta >= 2 ** 31) throw new FocusPatchError(`Branch target out of range at ${site.toString(16)}`)
  const encoded = Buffer.alloc(5)
  encoded[0] = call ? 0xe8 : 0xe9
  encoded.writeInt32LE(delta, 1)
  return encoded
}

function writeX64Hook(patched: Buffer, hook: X64Hook, offset: number, base: number, symbols: Readonly<Record<string, number>>): void {
  if ('replacement' in hook) {
    if (hook.replacement.length !== hook.expected.length) throw new FocusPatchError('Unexpected x64 replacement length')
    hook.replacement.copy(patched, offset)
    return
  }
  const symbol = symbols[hook.symbol]
  if (symbol === undefined) throw new FocusPatchError(`Unknown stub symbol ${hook.symbol}`)
  const replacement = encodeX64Branch(hook.site, base + symbol, hook.call)
  replacement.copy(patched, offset)
  patched.fill(0x90, offset + replacement.length, offset + hook.expected.length)
}

/**
 * Reject an executable whose hook instructions differ from the pinned release.
 * The digest check already rules this out for real input; this check names the changed site.
 * @param raw - executable bytes.
 * @param image - its parsed headers.
 */
export function checkWinX64Instructions(raw: Buffer, image: PortableExecutable): void {
  for (const hook of winHooks()) {
    const offset = mapRva(image, hook.site, hook.expected.length)
    if (!raw.subarray(offset, offset + hook.expected.length).equals(hook.expected)) {
      throw new FocusPatchError(`Unexpected original instruction at RVA ${hook.site.toString(16)}`)
    }
  }
}

/** The pinned Windows hook list, exposed so tests can build a matching synthetic image. */
export function winX64HookSites(): readonly { readonly site: number; readonly expected: Buffer }[] {
  return winHooks().map(({ site, expected }) => ({ site, expected }))
}

/**
 * Return the patched Windows executable.
 * @param raw - the pinned original electron.exe.
 * @returns the patched executable bytes.
 */
export function patchWinX64Executable(raw: Buffer): Buffer {
  if (digest(raw) !== SHA256_WIN_X64) {
    throw new FocusPatchError(`Requires the exact original Electron ${PATCHED_ELECTRON_VERSION} Windows x64 executable`)
  }
  const image = parsePortableExecutable(raw)
  const text = image.sections[0]!
  const pdata = image.sections[3]
  if (image.imageSize !== 0xEC71000 || image.sectionCount !== 15 || text.name !== '.text' || pdata?.name !== '.pdata'
    || align(text.rva + text.virtualSize, 16) !== WIN_X64_STUB_RVA) {
    throw new FocusPatchError('Unexpected original PE image layout')
  }
  const authenticode = image.optionalOffset + 112 + 4 * 8
  if (raw.readUInt32LE(authenticode) !== 0 || raw.readUInt32LE(authenticode + 4) !== 0) {
    throw new FocusPatchError('Refusing an Authenticode-signed image')
  }
  checkWinX64Instructions(raw, image)
  const exception = image.optionalOffset + 112 + 3 * 8
  if (raw.readUInt32LE(exception) !== pdata.rva || raw.readUInt32LE(exception + 4) !== pdata.virtualSize
    || pdata.virtualSize % 12 !== 0 || WIN_X64_STUB_UNWIND.length !== 36) {
    throw new FocusPatchError('Unexpected PE or stub exception table')
  }
  const patched = extendWinSections(raw, image, text, pdata)
  const layout = parsePortableExecutable(patched)
  WIN_X64_STUB_BYTES.copy(patched, mapRva(layout, WIN_X64_STUB_RVA, WIN_X64_STUB_BYTES.length))
  for (const hook of winHooks()) {
    writeX64Hook(patched, hook, mapRva(layout, hook.site, hook.expected.length), 0, WIN_X64_STUB_SYMBOLS)
  }
  // The loader binary-searches .pdata by function RVA. Electron also has functions beyond .text.
  const size = pdata.virtualSize + WIN_X64_STUB_UNWIND.length
  const offset = mapRva(layout, pdata.rva, size)
  const records = patched.subarray(offset, offset + size)
  let insert = 0
  while (insert < pdata.virtualSize && records.readUInt32LE(insert) < WIN_X64_STUB_RVA) insert += 12
  records.copyWithin(insert + WIN_X64_STUB_UNWIND.length, insert, pdata.virtualSize)
  WIN_X64_STUB_UNWIND.copy(records, insert)
  patched.writeUInt32LE(size, exception + 4)
  let previousEnd = 0
  for (let at = 0; at < size; at += 12) {
    const start = records.readUInt32LE(at)
    const end = records.readUInt32LE(at + 4)
    const unwind = records.readUInt32LE(at + 8)
    if (!(previousEnd <= start && start < end && unwind !== 0)) {
      throw new FocusPatchError('Invalid or overlapping runtime-function records')
    }
    previousEnd = end
  }
  // The pinned CodeView entry stores both an RVA and a file offset into .rdata.
  const debug = image.optionalOffset + 112 + 6 * 8
  const codeView = mapRva(layout, raw.readUInt32LE(debug), 28)
  if (raw.readUInt32LE(debug + 4) !== 28 || patched.readUInt32LE(codeView + 12) !== 2) {
    throw new FocusPatchError('Unexpected PE debug directory')
  }
  patched.writeUInt32LE(mapRva(layout, patched.readUInt32LE(codeView + 20), patched.readUInt32LE(codeView + 16)), codeView + 24)
  return patched
}

// electron-builder can rewrite .rsrc only when .reloc is the sole section after it.
// Both extensions fit in the last mapped page of their section, so only file offsets move.
function extendWinSections(raw: Buffer, image: PortableExecutable, text: Section, pdata: Section): Buffer {
  const textSize = WIN_X64_STUB_RVA - text.rva + WIN_X64_STUB_BYTES.length
  const pdataSize = pdata.virtualSize + WIN_X64_STUB_UNWIND.length
  const codeGrowth = align(textSize, FILE_ALIGNMENT) - text.rawSize
  const dataGrowth = align(pdataSize, FILE_ALIGNMENT) - pdata.rawSize
  const textEnd = text.offset + text.rawSize
  const pdataEnd = pdata.offset + pdata.rawSize
  const patched = Buffer.concat([raw.subarray(0, textEnd), Buffer.alloc(codeGrowth, 0xcc),
    raw.subarray(textEnd, pdataEnd), Buffer.alloc(dataGrowth), raw.subarray(pdataEnd)])
  patched.writeUInt32LE(raw.readUInt32LE(image.optionalOffset + 4) + codeGrowth, image.optionalOffset + 4)
  patched.writeUInt32LE(raw.readUInt32LE(image.optionalOffset + 8) + dataGrowth, image.optionalOffset + 8)
  for (const [index, section] of image.sections.entries()) {
    const header = image.tableOffset + index * 40
    const shift = (section.offset >= textEnd ? codeGrowth : 0) + (section.offset >= pdataEnd ? dataGrowth : 0)
    patched.writeUInt32LE(section.offset + shift, header + 20)
    if (section !== text && section !== pdata) continue
    const size = section === text ? textSize : pdataSize
    patched.writeUInt32LE(size, header + 8)
    patched.writeUInt32LE(align(size, FILE_ALIGNMENT), header + 16)
  }
  return patched
}

/**
 * Report whether this target has patch offsets.
 * @param platform - `process.platform` of the target.
 * @param arch - `process.arch` of the target.
 * @returns whether {@link patchElectronBinary} accepts the target.
 */
export function isFocusPatchSupported(platform: NodeJS.Platform, arch: string): boolean {
  try {
    resolveTarget(platform, arch)
    return true
  } catch (error) {
    if (error instanceof UnsupportedFocusPatchTarget) return false
    throw error
  }
}

/**
 * Patch the Electron binary of a prepared distribution.
 * @param distribution - extracted Electron distribution directory.
 * @param platform - `process.platform` of the packaged target.
 * @param arch - `process.arch` of the packaged target.
 * @returns the patched file path.
 */
export function patchElectronDistribution(distribution: string, platform: NodeJS.Platform, arch: string): string {
  return patchElectronBinary(join(distribution, resolveTarget(platform, arch).relativePath), platform, arch)
}

/**
 * Patch one Electron binary in place.
 * @param path - the binary to replace.
 * @param platform - `process.platform` the binary belongs to.
 * @param arch - `process.arch` the binary belongs to.
 * @returns the patched file path.
 */
export function patchElectronBinary(path: string, platform: NodeJS.Platform, arch: string): string {
  const target = resolveTarget(platform, arch)
  const patched = target.patch(readFileSync(path))
  const staging = join(dirname(path), `.${process.pid}.focus-patch`)
  try {
    writeFileSync(staging, patched, { mode: statSync(path).mode })
    renameSync(staging, path)
  } catch (error) {
    try {
      unlinkSync(staging)
    } catch (_missingStaging) {
      // The staging file may not exist when the write itself failed.
    }
    throw error
  }
  return path
}

/** Development caches track both source files because hook locations can change independently of the stubs. */
export const FOCUS_PATCH_REVISION = createHash('sha256')
  .update(readFileSync(import.meta.filename))
  .update(readFileSync(new URL('./stubs.generated.ts', import.meta.url)))
  .digest('hex')
  .slice(0, 16)

/** One supported Electron binary. */
export interface FocusTarget {
  /** Path of the patched native binary, relative to the distribution root. */
  readonly relativePath: string
  readonly patch: (raw: Buffer) => Buffer
}

/**
 * Resolve the binary patched for one packaging target.
 * @param platform - `process.platform` of the target.
 * @param arch - `process.arch` of the target.
 * @returns the supported binary description.
 */
export function resolveTarget(platform: NodeJS.Platform, arch: string): FocusTarget {
  if (platform === 'darwin' && (arch === 'arm64' || arch === 'x64')) {
    return { relativePath: MAC_FRAMEWORK, patch: arch === 'arm64' ? patchArm64Framework : patchMacX64Framework }
  }
  if (platform === 'linux' && arch === 'x64') {
    return { relativePath: 'electron', patch: patchLinuxX64Executable }
  }
  if (platform === 'win32' && arch === 'x64') {
    return { relativePath: 'electron.exe', patch: patchWinX64Executable }
  }
  throw new UnsupportedFocusPatchTarget(
    `The DSH focus patch has no ${platform}/${arch} support yet; add its offsets before packaging that target`,
  )
}
