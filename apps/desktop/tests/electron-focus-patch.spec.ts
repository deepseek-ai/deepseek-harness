/** Check focus patch instructions and exercise packaging when a pinned distribution is available. */

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { editWindowsResources } from 'app-builder-lib/out/util/resEdit.js'
import { describe, expect, it } from 'vitest'
import {
  arm64HookWords,
  CAVE,
  CAVE_END,
  checkArm64Instructions,
  checkWinX64Instructions,
  encodeBranch,
  encodeX64Branch,
  FocusPatchError,
  mapRva,
  parsePortableExecutable,
  patchArm64Framework,
  patchMacX64Framework,
  patchWinX64Executable,
  resolveTarget,
  UnsupportedFocusPatchTarget,
  winX64HookSites,
  type Arm64View,
} from '../packaging/electron-focus-patch/patch.ts'
import { linkWinX64Stubs, readMacStubs, relocateArm64Stubs } from '../packaging/electron-focus-patch/link.ts'
import { prepareDevelopmentElectron } from '../scripts/development-electron.ts'
import { ARM64_STUB_BYTES, ARM64_STUB_SYMBOLS, MAC_X64_STUB_ADDRESS, MAC_X64_STUB_BYTES, MAC_X64_STUB_SYMBOLS,
  LINUX_X64_STUB_ADDRESS, LINUX_X64_STUB_BYTES, LINUX_X64_STUB_SYMBOLS,
  WIN_X64_STUB_BYTES, WIN_X64_STUB_SYMBOLS, WIN_X64_STUB_UNWIND }
  from '../packaging/electron-focus-patch/stubs.generated.ts'

const FIXTURES = join(import.meta.dirname, 'fixtures', 'electron-focus-patch')
const SOURCES = join(import.meta.dirname, '..', 'packaging', 'electron-focus-patch')

/** Sparse framework view holding only the words the check reads; every other byte reads as zero. */
function sparseFramework(words: ReadonlyMap<number, number>): Arm64View {
  return {
    length: CAVE_END,
    readUInt32LE: offset => words.get(offset) ?? 0,
    subarray: (start, end) => new Uint8Array(end - start),
  }
}

function pinnedArm64Words(): Map<number, number> {
  return new Map(arm64HookWords().map(({ site, word }) => [site, word]))
}

/** Build a minimal PE32+ image with one file-backed section that holds every pinned hook. */
function syntheticWinImage(): Buffer {
  const sites = winX64HookSites()
  const low = Math.min(...sites.map(hook => hook.site)) & ~0xfff
  const high = Math.max(...sites.map(hook => hook.site + hook.expected.length))
  const size = (high - low + 0x1ff) & ~0x1ff
  const raw = Buffer.alloc(0x400 + size)
  raw.write('MZ', 0, 'latin1')
  raw.writeUInt32LE(0x80, 0x3c)
  raw.write('PE\0\0', 0x80, 'latin1')
  raw.writeUInt16LE(0x8664, 0x84)
  raw.writeUInt16LE(1, 0x86)
  raw.writeUInt16LE(240, 0x94)
  raw.writeUInt16LE(0x20b, 0x98)
  raw.writeUInt32LE(0x1000, 0x98 + 32)
  raw.writeUInt32LE(0x200, 0x98 + 36)
  raw.writeUInt32LE(high + 0x1000, 0x98 + 56)
  raw.writeUInt32LE(0x400, 0x98 + 60)
  const table = 0x98 + 240
  raw.write('.text', table, 'latin1')
  raw.writeUInt32LE(size, table + 8)
  raw.writeUInt32LE(low, table + 12)
  raw.writeUInt32LE(size, table + 16)
  raw.writeUInt32LE(0x400, table + 20)
  raw.writeUInt32LE(0x60000020, table + 36)
  for (const hook of sites) hook.expected.copy(raw, 0x400 + hook.site - low)
  return raw
}

describe('arm64 framework instruction check', () => {
  it('accepts the pinned hook instructions and zero padding', () => {
    expect(() => { checkArm64Instructions(sparseFramework(pinnedArm64Words())) }).not.toThrow()
  })

  it('names each changed hook site', () => {
    for (const { site } of arm64HookWords()) {
      const words = pinnedArm64Words()
      words.set(site, (words.get(site)! ^ 1) >>> 0)
      expect(() => { checkArm64Instructions(sparseFramework(words)) }, site.toString(16))
        .toThrow(/Unexpected original instruction/)
    }
  })

  it('rejects padding that already holds code', () => {
    const view = { ...sparseFramework(pinnedArm64Words()), subarray: (start: number, end: number) => new Uint8Array(end - start).fill(1) }
    expect(() => { checkArm64Instructions(view) }).toThrow(/zero-filled executable padding/)
  })

  it('rejects a framework shorter than its padding', () => {
    expect(() => { checkArm64Instructions({ ...sparseFramework(pinnedArm64Words()), length: CAVE }) }).toThrow(/shorter/)
  })

  it('rejects any image other than the pinned digest', () => {
    expect(() => patchArm64Framework(Buffer.alloc(16))).toThrow(FocusPatchError)
  })
})

describe('arm64 branch encoding', () => {
  it('encodes unsigned B and BL words', () => {
    expect(encodeBranch(0x1000, 0x2000, true)).toBe(0x94000400)
    expect(encodeBranch(0x2000, 0x1000, false)).toBe(0x17fffc00)
  })

  it('rejects unaligned and out-of-range targets', () => {
    expect(() => encodeBranch(0, 2, false)).toThrow(/out of range/)
    expect(() => encodeBranch(0, 1 << 28, false)).toThrow(/out of range/)
  })
})

describe('committed stub constants', () => {
  it('fit the executable padding and expose every hooked routine', () => {
    expect(ARM64_STUB_BYTES.length).toBeLessThanOrEqual(CAVE_END - CAVE)
    for (const name of ['input_focus', 'predispatch', 'predispatch_secondary', 'input_route',
      'stop_emulation', 'bring_to_front', 'contents_focus', 'guest_widget']) {
      expect(ARM64_STUB_SYMBOLS[name], name).toBeTypeOf('number')
    }
    expect(LINUX_X64_STUB_SYMBOLS.predispatch_secondary).toBeTypeOf('number')
    for (const name of ['input_focus', 'predispatch', 'input_route', 'stop_emulation', 'bring_to_front']) {
      expect(LINUX_X64_STUB_SYMBOLS[name], name).toBeTypeOf('number')
      expect(MAC_X64_STUB_SYMBOLS[name], name).toBeTypeOf('number')
      expect(WIN_X64_STUB_SYMBOLS[name], name).toBeTypeOf('number')
    }
    expect(WIN_X64_STUB_UNWIND.length).toBe(36)
  })
})

describe('stub regeneration', () => {
  it('relinks the committed arm64 object into the committed constants', () => {
    const relinked = relocateArm64Stubs(readFileSync(join(FIXTURES, 'stubs-mac-arm64.o')))
    expect(relinked.bytes.equals(ARM64_STUB_BYTES)).toBe(true)
    expect(relinked.symbols).toEqual(ARM64_STUB_SYMBOLS)
  })

  it('reads the pinned Intel stub address, entry offsets and instructions from the Mach-O object', () => {
    const stubs = readMacStubs(readFileSync(join(FIXTURES, 'stubs-mac-x64.o')), 'x64')
    expect(stubs.bytes).toEqual(MAC_X64_STUB_BYTES)
    expect(stubs.symbols).toEqual({ stub_address: MAC_X64_STUB_ADDRESS, ...MAC_X64_STUB_SYMBOLS })
    expect(MAC_X64_STUB_ADDRESS + stubs.bytes.length).toBeLessThanOrEqual(0xC6CD000)
  })

  it('keeps Linux x64 instructions inside the executable alignment padding', () => {
    const stubs = readMacStubs(readFileSync(join(FIXTURES, 'stubs-linux-x64.o')), 'x64')
    expect(stubs.bytes).toEqual(LINUX_X64_STUB_BYTES)
    expect(stubs.symbols).toEqual({ stub_address: LINUX_X64_STUB_ADDRESS, ...LINUX_X64_STUB_SYMBOLS })
    expect(LINUX_X64_STUB_ADDRESS).toBeGreaterThanOrEqual(0x5E43832)
    expect(LINUX_X64_STUB_ADDRESS + stubs.bytes.length).toBeLessThanOrEqual(0x5E44000)
  })

  it('relinks the committed Windows x64 object into the committed constants', () => {
    const relinked = linkWinX64Stubs(readFileSync(join(FIXTURES, 'stubs-win-x64.obj')))
    expect(relinked.bytes.equals(WIN_X64_STUB_BYTES)).toBe(true)
    expect(relinked.unwind.equals(WIN_X64_STUB_UNWIND)).toBe(true)
    expect(relinked.symbols).toEqual(WIN_X64_STUB_SYMBOLS)
  })

  it('rejects objects of another format or architecture', () => {
    expect(() => relocateArm64Stubs(Buffer.alloc(64))).toThrow(/arm64 Mach-O/)
    const coff = Buffer.from(readFileSync(join(FIXTURES, 'stubs-win-x64.obj')))
    coff.writeUInt16LE(0x14c, 0)
    expect(() => linkWinX64Stubs(coff)).toThrow(/x64 COFF/)
  })

  it.skipIf(process.platform !== 'darwin' || process.arch !== 'arm64' || !existsSync('/usr/bin/clang'))(
    'returns from guest focus when the main frame is absent', () => {
      const work = mkdtempSync(join(tmpdir(), 'focus-empty-frame-'))
      try {
        const executable = join(work, 'empty-frame')
        // X9 points to a zeroed delegate. Calling the unlinked widget routine would trap.
        execFileSync('/usr/bin/clang', [join(FIXTURES, 'stubs-mac-arm64.o'), '-x', 'assembler', '-', '-o', executable], {
          input: `.text
.globl _main
_main:
    adrp x9, _delegate@PAGE
    add x9, x9, _delegate@PAGEOFF
    b _guest_widget
.zerofill __DATA,__bss,_delegate,0x8b0,3
`,
        })
        execFileSync(executable)
      } finally {
        rmSync(work, { recursive: true, force: true })
      }
    },
  )

  it.skipIf(!existsSync('/usr/bin/clang')).each(['mac-arm64', 'mac-x64', 'linux-x64'] as const)(
    'matches a fresh %s assembly of the source', (target) => {
      const arch = target === 'mac-arm64' ? 'arm64' : 'x64'
      const work = mkdtempSync(join(tmpdir(), 'focus-stubs-'))
      try {
        const object = join(work, 'stubs.o')
        const triple = arch === 'x64' ? 'x86_64-apple-darwin' : 'arm64-apple-darwin'
        execFileSync('/usr/bin/clang', ['-target', triple, '-I', SOURCES, '-c', join(SOURCES, `focus-stubs-${target}.s`), '-o', object])
        const fresh = readMacStubs(readFileSync(object), arch)
        expect(fresh).toEqual(readMacStubs(readFileSync(join(FIXTURES, `stubs-${target}.o`)), arch))
      } finally {
        rmSync(work, { recursive: true, force: true })
      }
    },
  )
})

describe('Windows x64 executable checks', () => {
  it('accepts the pinned hook bytes and names each changed site', () => {
    const raw = syntheticWinImage()
    const image = parsePortableExecutable(raw)
    expect(() => { checkWinX64Instructions(raw, image) }).not.toThrow()
    for (const hook of winX64HookSites()) {
      const changed = Buffer.from(raw)
      const offset = mapRva(image, hook.site)
      changed[offset] = changed[offset]! ^ 1
      expect(() => { checkWinX64Instructions(changed, image) }, hook.site.toString(16)).toThrow(/Unexpected original instruction/)
    }
  })

  it('maps only file-backed ranges', () => {
    const image = parsePortableExecutable(syntheticWinImage())
    const section = image.sections[0]!
    expect(mapRva(image, section.rva, 4)).toBe(section.offset)
    expect(() => mapRva(image, section.rva + section.rawSize, 1)).toThrow(/not file-backed/)
    expect(() => mapRva(image, section.rva, 0)).toThrow(/nonempty/)
  })

  it('rejects other signatures, machines and truncation', () => {
    for (const [offset, value] of [[0, 'NO'], [0x80, 'NOPE']] as const) {
      const raw = syntheticWinImage()
      raw.write(value, offset, 'latin1')
      expect(() => parsePortableExecutable(raw)).toThrow(FocusPatchError)
    }
    const machine = syntheticWinImage()
    machine.writeUInt16LE(0x14c, 0x84)
    expect(() => parsePortableExecutable(machine)).toThrow(/x64 PE32\+/)
    expect(() => parsePortableExecutable(syntheticWinImage().subarray(0, 0x200))).toThrow(FocusPatchError)
  })

  it('rejects any image other than the pinned digest', () => {
    expect(() => patchWinX64Executable(syntheticWinImage())).toThrow(/exact original/)
  })

  it('encodes rel32 calls and jumps', () => {
    expect(encodeX64Branch(0x1000, 0x2000, true).toString('hex')).toBe('e8fb0f0000')
    expect(encodeX64Branch(0x2000, 0x1000, false).toString('hex')).toBe('e9fbefffff')
  })
})

describe('development staging', () => {
  it('rejects an unsupported target before copying a distribution', () => {
    expect(() => prepareDevelopmentElectron({ electron: '/nonexistent/electron', directory: '/nonexistent/stage',
      platform: 'linux', arch: 'arm64' })).toThrow(UnsupportedFocusPatchTarget)
  })
})

describe('packaging target', () => {
  it('patches the qualified targets and fails loud for the rest', () => {
    expect(resolveTarget('darwin', 'arm64').relativePath).toContain('Electron Framework')
    expect(resolveTarget('win32', 'x64').relativePath).toBe('electron.exe')
    const intel = resolveTarget('darwin', 'x64')
    expect(intel.relativePath).toBe(resolveTarget('darwin', 'arm64').relativePath)
    expect(intel.patch).toBe(patchMacX64Framework)
    expect(() => intel.patch(Buffer.alloc(16))).toThrow(/exact original/)
    const linux = resolveTarget('linux', 'x64')
    expect(linux.relativePath).toBe('electron')
    expect(() => linux.patch(Buffer.alloc(16))).toThrow(/exact original/)
    expect(() => resolveTarget('linux', 'arm64')).toThrow(UnsupportedFocusPatchTarget)
  })
})

// Windows and Linux x64 can use the distribution installed with the desktop workspace.
// Reading, copying and hashing a complete distribution can exceed the unit timeout on an Intel Mac.
const distributionTest = { timeout: 30_000 }
const arm64Framework = process.env.DSH_FOCUS_PATCH_MAC_ARM64
const intelFramework = process.env.DSH_FOCUS_PATCH_MAC_X64
const require = createRequire(import.meta.url)
const linuxExecutable = process.env.DSH_FOCUS_PATCH_LINUX_X64 ?? (process.platform === 'linux' && process.arch === 'x64'
  ? join(dirname(require.resolve('electron/package.json')), 'dist', 'electron') : undefined)
const winExecutable = process.env.DSH_FOCUS_PATCH_WIN_X64 ?? (process.platform === 'win32' && process.arch === 'x64'
  ? join(dirname(require.resolve('electron/package.json')), 'dist', 'electron.exe') : undefined)

describe.skipIf(arm64Framework === undefined || !existsSync(arm64Framework))('pinned arm64 framework', () => {
  it('produces the qualified patched framework', distributionTest, () => {
    const patched = patchArm64Framework(readFileSync(arm64Framework!))
    expect(createHash('sha256').update(patched).digest('hex'))
      .toBe('723ea4a901873eda3e881f627b8c4df3ef1f9a02a89668ac93aa6f8648df498f')
  })
})

describe.skipIf(intelFramework === undefined || !existsSync(intelFramework))('pinned Intel macOS framework', () => {
  it('produces the framework qualified by the native focus fixture', distributionTest, () => {
    const patched = patchMacX64Framework(readFileSync(intelFramework!))
    expect(createHash('sha256').update(patched).digest('hex'))
      .toBe('493ea394486ca4b2a1d18716d72cda1bcc23a36f88cd9893d05d01ea0badb6fc')
  })
})

describe.skipIf(linuxExecutable === undefined || !existsSync(linuxExecutable))('pinned Linux x64 executable', () => {
  it('preserves the ELF headers and reaches each stub at its virtual address', distributionTest, () => {
    const stock = readFileSync(linuxExecutable!)
    const patched = resolveTarget('linux', 'x64').patch(stock)
    expect(createHash('sha256').update(patched).digest('hex'))
      .toBe('c1be412bbbee0c284deb6ce5bd074fb5ce3938ad871b72bc01e1211783bf3b54')
    expect(patched.length).toBe(stock.length)
    expect(patched.subarray(0, 0x1000).equals(stock.subarray(0, 0x1000))).toBe(true)
    const load = Number(stock.readBigUInt64LE(32)) + 3 * stock.readUInt16LE(54)
    expect(stock.readUInt32LE(load)).toBe(1) // PT_LOAD
    expect(stock.readUInt32LE(load + 4)).toBe(5) // PF_R | PF_X
    const bias = Number(stock.readBigUInt64LE(load + 16) - stock.readBigUInt64LE(load + 8))
    const offset = LINUX_X64_STUB_ADDRESS - bias
    expect(stock.subarray(offset, offset + LINUX_X64_STUB_BYTES.length).every(byte => byte === 0xCC)).toBe(true)
    expect(patched.subarray(offset, offset + LINUX_X64_STUB_BYTES.length)).toEqual(LINUX_X64_STUB_BYTES)
    for (const [site, symbol] of [
      [0x83563E9, 'input_focus'], [0x835687C, 'input_route'], [0x8603420, 'predispatch'],
      [0x8603460, 'predispatch_secondary'], [0x834BCE9, 'stop_emulation'], [0x8385E8D, 'bring_to_front'],
    ] as const) {
      expect(site + 5 + patched.readInt32LE(site - bias + 1)).toBe(LINUX_X64_STUB_ADDRESS + LINUX_X64_STUB_SYMBOLS[symbol]!)
    }
  })
})

describe.skipIf(winExecutable === undefined || !existsSync(winExecutable))('pinned Windows x64 executable', () => {
  it('preserves the focus patch through both electron-builder resource writes', distributionTest, async () => {
    // electron-builder omits this internal Windows packaging step from its declarations.
    const { addWinAsarIntegrity } = require('app-builder-lib/out/electron/electronWin.js') as {
      addWinAsarIntegrity: (file: string, integrity: Record<string, { algorithm: string; hash: string }>) => Promise<void>
    }
    const patched = patchWinX64Executable(readFileSync(winExecutable!))
    expect(createHash('sha256').update(patched).digest('hex'))
      .toBe('3aee483324080410281c88da30e9215e09a9ead1e6cfb448e155e641c682ed80')
    const work = mkdtempSync(join(tmpdir(), 'focus-resources-'))
    try {
      const file = join(work, 'electron.exe')
      writeFileSync(file, patched)
      const hash = createHash('sha256').update('test ASAR header').digest('hex')
      await addWinAsarIntegrity(file, { 'resources/app.asar': { algorithm: 'SHA256', hash } })
      await editWindowsResources({ file, versionStrings: { ProductName: 'DeepSeek Harness' },
        fileVersion: '1.0.0.0', productVersion: '1.0.0' })
      const packaged = readFileSync(file)
      const before = parsePortableExecutable(patched)
      const after = parsePortableExecutable(packaged)
      const resources = after.sections.find(section => section.name === '.rsrc')!
      expect(packaged.subarray(resources.offset, resources.offset + resources.rawSize).includes(hash)).toBe(true)
      for (const name of ['.text', '.pdata']) {
        const section = before.sections.find(entry => entry.name === name)!
        const offset = mapRva(after, section.rva, section.virtualSize)
        expect(packaged.subarray(offset, offset + section.virtualSize)
          .equals(patched.subarray(section.offset, section.offset + section.virtualSize)), name).toBe(true)
      }
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })
})
