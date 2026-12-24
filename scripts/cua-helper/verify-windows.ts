/** Check the selected Windows npm tarball against the release commit and its file manifests. */
import { createHash } from 'node:crypto'
import { list } from 'tar'
import { z } from 'zod'

const prefix = 'package/native/bin/win-x64/'
const manifestName = 'cua-helper.json'
const appCastManifestName = 'dsh-app-cast-helper.json'
const executable = 'dsh-cua-windows.exe'
const appCastExecutable = 'dsh-app-cast-helper.exe'
const appCastLicense = 'dsh-app-cast-helper.LICENSE'
const digest = z.string().regex(/^[a-f0-9]{64}$/u)
const manifest = z.object({
  schemaVersion: z.literal(1), commit: z.string().regex(/^[a-f0-9]{40}$/u), platform: z.literal('windows'), architecture: z.literal('x64'),
  signing: z.literal('authenticode'), executable: z.literal(executable), sha256: digest,
  files: z.record(z.string(), digest),
})
const appCastManifest = z.object({
  platform: z.literal('win32-x64'), sha256: digest, sdk: z.string().min(1),
})

/**
 * Require the signed win-x64 CUA and app-cast payload in the Windows provider selected for publication.
 * @param tarball - Path from the npm publication order.
 * @param expected - Commit checked out for publication.
 * @throws If the archive contains an unexpected native directory or fails the commit, signing, or file checks.
 */
export function verifyWindowsHelperTarball(tarball: string, expected: { commit: string }): void {
  const files = new Map<string, string>()
  let contents: Buffer | undefined
  let appCastContents: Buffer | undefined
  list({ file: tarball, strict: true, sync: true, onReadEntry(entry) {
    if (!entry.path.startsWith('package/') || entry.path.includes('\\') || entry.path.includes('//') || entry.path.split('/').some(part => part === '.' || part === '..')
      || (entry.type !== 'File' && entry.type !== 'Directory')) throw new Error(`Invalid Windows CUA package entry: ${entry.path}`)
    if (!entry.path.toLowerCase().startsWith('package/native/')) return
    if (entry.type === 'Directory' && prefix.startsWith(entry.path.replace(/\/?$/u, '/'))) return
    if (!entry.path.startsWith(prefix)) throw new Error(`Unexpected Windows CUA native path: ${entry.path}`)
    if (entry.type === 'Directory') return
    const name = entry.path.slice(prefix.length)
    if (name === manifestName) {
      if (contents) throw new Error('Duplicate Windows CUA manifest')
      const chunks: Buffer[] = []
      entry.on('data', (chunk: Buffer) => { chunks.push(chunk) })
      entry.on('end', () => { contents = Buffer.concat(chunks) })
      return
    }
    if (files.has(name)) throw new Error(`Duplicate Windows CUA file: ${name}`)
    const hash = createHash('sha256')
    const appCastChunks: Buffer[] | undefined = name === appCastManifestName ? [] : undefined
    entry.on('data', (chunk: Buffer) => {
      hash.update(chunk)
      appCastChunks?.push(chunk)
    })
    entry.on('end', () => {
      files.set(name, hash.digest('hex'))
      if (appCastChunks) appCastContents = Buffer.concat(appCastChunks)
    })
  } })
  if (!contents) throw new Error('Windows CUA manifest is missing')
  const receipt = manifest.parse(JSON.parse(contents.toString('utf8')))
  if (receipt.commit !== expected.commit) throw new Error('Windows CUA helper was built from a different commit')
  if (files.get(executable) !== receipt.sha256 || files.size !== Object.keys(receipt.files).length
    || !files.has(appCastExecutable) || !files.has(appCastLicense) || !appCastContents) {
    throw new Error('Windows CUA executable or file list differs from the manifest')
  }
  for (const [name, hash] of files) {
    if (hash !== receipt.files[name]) throw new Error(`Windows CUA file differs from the manifest: ${name}`)
  }
  const appCastReceipt = appCastManifest.parse(JSON.parse(appCastContents.toString('utf8')))
  if (appCastReceipt.sha256 !== files.get(appCastExecutable)) {
    throw new Error('Windows app-cast helper differs from its build record')
  }
}
