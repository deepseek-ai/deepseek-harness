/** Reject incomplete or modified CUA payloads before any npm publication. */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { extract } from 'tar'
import { z } from 'zod'
import { CUA_MANIFEST, verifyCuaHelperPayload } from './payload.ts'
import { verifyCuaHelperPayloadWindows } from './payload-windows.ts'

async function verifyTarball(tarball: string, verify: (packageRoot: string) => void): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'cua-publish-verify-'))
  try {
    let invalidEntry: string | undefined
    await extract({ file: tarball, cwd: root, strict: true, filter: (path, entry) => {
      if (!path.startsWith('package/') || path.split('/').includes('..')
        || !('type' in entry) || !['File', 'Directory'].includes(entry.type)) {
        invalidEntry = path
        return false
      }
      return true
    } })
    if (invalidEntry !== undefined) throw new Error(`Invalid CUA package entry: ${invalidEntry}`)
    verify(join(root, 'package'))
  } finally { rmSync(root, { recursive: true, force: true }) }
}

/**
 * Verify both helper applications in the exact provider tarball being published.
 * @param tarball - pnpm-produced provider package archive.
 * @param expected - Helper source digest of the publishing checkout.
 * @returns Resolves only when the archive has complete, digest-verified application generations.
 */
export async function verifyCuaHelperTarball(tarball: string, expected: { sourceDigest: string }): Promise<void> {
  await verifyTarball(tarball, (root) => { verifyCuaHelperPayload(root, expected) })
}

/**
 * Verify the packed win-x64 helper inventory and bind its producer commit to this release.
 * @param tarball - pnpm-produced Windows provider archive.
 * @param expected - Commit of the publish checkout.
 * @returns Resolves only when every helper file and the commit match.
 */
export async function verifyCuaHelperTarballWindows(tarball: string, expected: { commit: string }): Promise<void> {
  await verifyTarball(tarball, (root) => {
    const directory = join(root, 'native/bin/win-x64')
    // The pack job checked the producer's build key. The independent identity at publication is the checkout commit.
    const identity = z.object({ buildKey: z.string() }).parse(JSON.parse(readFileSync(join(directory, CUA_MANIFEST), 'utf8')))
    const manifest = verifyCuaHelperPayloadWindows(directory, identity)
    if (manifest.commit !== expected.commit) throw new Error('Windows CUA helper commit does not match the release checkout')
  })
}
