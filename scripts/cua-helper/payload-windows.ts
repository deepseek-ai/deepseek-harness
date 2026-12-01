/** Verify and stage the flat Windows publish tree produced by the helper workflow. */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { chmodSync, cpSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmdirSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { CUA_MANIFEST } from './payload.ts'

const executable = 'dsh-cua-windows.exe'
const digest = z.string().regex(/^[a-f0-9]{64}$/u)
const manifestSchema = z.strictObject({
  schemaVersion: z.literal(1), platform: z.literal('windows'), buildKey: digest,
  version: z.string().min(1), commit: z.string().regex(/^[a-f0-9]{40}$/u), architecture: z.enum(['x64', 'arm64']),
  executable: z.literal(executable), sha256: digest, signing: z.literal('unsigned'),
  // Keep every JSON key, including __proto__, in the inventory compared with the filesystem.
  files: z.custom<Record<string, string>>(files => files !== null && typeof files === 'object' && !Array.isArray(files)
    && Object.values(files).every(hash => digest.safeParse(hash).success), 'Expected file paths with SHA-256 digests'),
})
type Manifest = z.infer<typeof manifestSchema>
type Expected = { buildKey: string; architecture?: Manifest['architecture'] }
const invalidName = /[<>:"/\\|?*\p{Cc}]|[. ]$/u
const deviceName = /^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|(?:COM|LPT)[1-9¹²³]) *(?:\.|$)/iu

/**
 * Verify the producer identity and the exact set and SHA-256 of regular payload files. Links are not followed.
 * @param root - Extracted directory containing cua-helper.json alongside the executable and its runtime files.
 * @param expected - Selected producer build key and target architecture (default x64).
 * @returns The validated producer manifest.
 */
export function verifyCuaHelperPayloadWindows(root: string, expected: Expected): Manifest {
  assert(lstatSync(root).isDirectory() && lstatSync(join(root, CUA_MANIFEST)).isFile(), 'CUA helper requires a real directory and manifest')
  const manifest = manifestSchema.parse(JSON.parse(readFileSync(join(root, CUA_MANIFEST), 'utf8')))
  assert(manifest.buildKey === expected.buildKey, 'CUA artifact does not match the selected build key')
  assert(manifest.architecture === (expected.architecture ?? 'x64'), 'CUA artifact does not match the selected architecture')
  assert(manifest.files[executable] === manifest.sha256, 'CUA executable SHA-256 does not match the manifest alias')
  const remaining = new Map(Object.entries(manifest.files))
  // Only names enumerated on disk are opened. Even empty directories must be safe to copy to Windows.
  const visit = (directory: string): void => {
    const names = new Set<string>()
    for (const entry of readdirSync(join(root, directory), { withFileTypes: true })) {
      const { name } = entry
      const path = directory ? `${directory}/${name}` : name
      const folded = name.toUpperCase()
      assert(!names.has(folded) && !invalidName.test(name) && !deviceName.test(name), `Invalid Windows helper path: ${path}`)
      names.add(folded)
      if (path === CUA_MANIFEST) continue
      if (entry.isDirectory()) visit(path)
      else {
        assert(entry.isFile(), `Windows helper contains a link or special file: ${path}`)
        const hash = createHash('sha256').update(readFileSync(join(root, path))).digest('hex')
        assert(remaining.get(path) === hash, `Unlisted Windows helper file or SHA-256 mismatch: ${path}`)
        remaining.delete(path)
      }
    }
  }
  visit('')
  assert(remaining.size === 0, `Windows helper is missing manifest files: ${[...remaining.keys()].join(', ')}`)
  return manifest
}

/**
 * Stage the verified helper, including its manifest, without replacing existing provider files.
 * @param root - Extracted helper directory.
 * @param packageRoot - Provider package whose architecture directory must be new or empty.
 * @param expected - Selected producer build key and target architecture (default x64).
 */
export function stageCuaHelperPayloadWindows(root: string, packageRoot: string, expected: Expected): void {
  const { architecture } = verifyCuaHelperPayloadWindows(root, expected)
  const bin = join(packageRoot, 'native/bin')
  const destination = join(bin, `win-${architecture}`)
  for (const directory of [packageRoot, join(packageRoot, 'native'), bin, destination]) {
    const stat = lstatSync(directory, { throwIfNoEntry: false })
    assert(!stat || stat.isDirectory(), `CUA staging requires a real directory: ${directory}`)
  }
  mkdirSync(bin, { recursive: true })
  if (lstatSync(destination, { throwIfNoEntry: false })) {
    assert(readdirSync(destination).length === 0, `CUA staging requires an empty ${destination}; use a clean release checkout`)
    // Node 24.22 rejects copying a directory onto an existing one under errorOnExist, even when it is empty.
    rmdirSync(destination)
  }
  cpSync(root, destination, { recursive: true, force: false, errorOnExist: true })
  // Windows ZIPs carry no POSIX execute bits, but the WSL provider checks X_OK on the installed executable.
  chmodSync(join(destination, executable), 0o755)
}
