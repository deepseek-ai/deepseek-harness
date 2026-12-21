/** Check the selected Windows npm tarballs against the release commit and their file manifests. */
import { createHash } from 'node:crypto'
import { list } from 'tar'
import { z } from 'zod'

const commit = z.string().regex(/^[a-f0-9]{40}$/u)
const digest = z.string().regex(/^[a-f0-9]{64}$/u)
const cuaManifest = z.object({
  schemaVersion: z.literal(1), commit, platform: z.literal('windows'), architecture: z.literal('x64'),
  signing: z.literal('authenticode'), executable: z.literal('dsh-cua-windows.exe'), sha256: digest,
  files: z.record(z.string(), digest),
})
const appCastManifest = z.object({
  platform: z.literal('win32-x64'), sdk: z.string().min(1), commit, signing: z.literal('authenticode'),
  sha256: digest, files: z.record(z.string(), digest),
})

interface PayloadSpec {
  readonly label: string
  readonly scope: string
  readonly prefix: string
  readonly manifestName: string
  readonly executable: string
  readonly requiredFiles: readonly string[]
  readonly parse: (value: unknown) => { commit: string; sha256: string; files: Record<string, string> }
}

const cuaSpec: PayloadSpec = {
  label: 'Windows CUA', scope: 'package/native/', prefix: 'package/native/bin/win-x64/',
  manifestName: 'cua-helper.json', executable: 'dsh-cua-windows.exe', requiredFiles: ['dsh-cua-windows.exe'],
  parse: value => cuaManifest.parse(value),
}
const appCastSpec: PayloadSpec = {
  label: 'Windows app-cast', scope: 'package/native/bin/', prefix: 'package/native/bin/win32-x64/',
  manifestName: 'dsh-app-cast-helper.json', executable: 'dsh-app-cast-helper.exe',
  requiredFiles: ['dsh-app-cast-helper.exe', 'dsh-app-cast-helper.LICENSE'],
  parse: value => appCastManifest.parse(value),
}

function verifyPayload(tarball: string, expected: { commit: string }, spec: PayloadSpec): void {
  const files = new Map<string, string>()
  let contents: Buffer | undefined
  list({ file: tarball, strict: true, sync: true, onReadEntry(entry) {
    if (!entry.path.startsWith('package/') || entry.path.includes('\\') || entry.path.includes('//') || entry.path.split('/').some(part => part === '.' || part === '..')
      || (entry.type !== 'File' && entry.type !== 'Directory')) throw new Error(`Invalid ${spec.label} package entry: ${entry.path}`)
    if (!entry.path.toLowerCase().startsWith(spec.scope)) return
    if (entry.type === 'Directory' && spec.prefix.startsWith(entry.path.replace(/\/?$/u, '/'))) return
    if (!entry.path.startsWith(spec.prefix)) throw new Error(`Unexpected ${spec.label} native path: ${entry.path}`)
    if (entry.type === 'Directory') return
    const name = entry.path.slice(spec.prefix.length)
    if (name === spec.manifestName) {
      if (contents) throw new Error(`Duplicate ${spec.label} manifest`)
      const chunks: Buffer[] = []
      entry.on('data', (chunk: Buffer) => { chunks.push(chunk) })
      entry.on('end', () => { contents = Buffer.concat(chunks) })
      return
    }
    if (files.has(name)) throw new Error(`Duplicate ${spec.label} file: ${name}`)
    const hash = createHash('sha256')
    entry.on('data', (chunk: Buffer) => { hash.update(chunk) })
    entry.on('end', () => { files.set(name, hash.digest('hex')) })
  } })
  if (!contents) throw new Error(`${spec.label} manifest is missing`)
  const receipt = spec.parse(JSON.parse(contents.toString('utf8')))
  if (receipt.commit !== expected.commit) throw new Error(`${spec.label} helper was built from a different commit`)
  if (files.get(spec.executable) !== receipt.sha256 || files.size !== Object.keys(receipt.files).length
    || spec.requiredFiles.some(name => !files.has(name))) {
    throw new Error(`${spec.label} executable or file list differs from the manifest`)
  }
  for (const [name, hash] of files) {
    if (hash !== receipt.files[name]) throw new Error(`${spec.label} file differs from the manifest: ${name}`)
  }
}

/**
 * Require the signed win-x64 payload in the Windows provider selected for publication.
 * @param tarball - Path from the npm publication order.
 * @param expected - Commit checked out for publication.
 * @throws If the archive contains an unexpected native directory or fails the commit or file checks.
 */
export function verifyWindowsHelperTarball(tarball: string, expected: { commit: string }): void {
  verifyPayload(tarball, expected, cuaSpec)
}

/**
 * Require the signed win32-x64 capture helper payload in the app-cast tarball selected for publication.
 * @param tarball - Path from the npm publication order.
 * @param expected - Commit checked out for publication.
 * @throws If `native/bin/` contains unexpected entries or fails the commit, signing, or file checks.
 */
export function verifyWindowsAppCastTarball(tarball: string, expected: { commit: string }): void {
  verifyPayload(tarball, expected, appCastSpec)
}
