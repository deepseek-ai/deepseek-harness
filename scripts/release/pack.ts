/**
 * Pack one family's public packages into a staging directory; the release command
 * also records their publish order.
 *
 * One `pnpm pack --recursive` does the packing: pnpm schedules the members over its
 * own dependency graph, so the run pays for one process and one workspace scan
 * instead of one of each per package. Only the order pnpm visits members in is
 * pnpm's to choose; the recorded publish order stays the family's own sequence. The
 * output directory is then required to hold exactly the family's member tarballs, and
 * each is validated against the family's payload rules.
 *
 * pnpm selects exactly the family's member directories, so no other workspace package
 * is packed or runs a lifecycle script. Inside a member, pnpm runs the member's own
 * `prepack`/`prepare`/`postpack` scripts when the manifest declares them; the dsh
 * family declares none. `@deepseek-ai/dsh` once staged its documentation tree there;
 * that tree is now a build product, and this command refuses to pack the package while
 * its own `docs/` lacks what a complete build staged.
 *
 * The release command is the release boundary: it runs without credentials, produces
 * every tarball from one commit, and hands the publish step exactly those bytes
 * ([rationale](../../.agents/notes/implemented/process/2026-08-10-npm-release-sequences.md)).
 */

import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { pnpmInvocation } from '../pnpm-invocation.ts'
import { releaseFamily, tarballName, type ReleaseFamily, type ReleaseMember } from './families.ts'
import { isEntry, runConcurrent } from './process.ts'
import { PUBLISH_ORDER_FILE, packedManifest, tarballFiles } from './tarball.ts'

/** Where pack output lands when `--out` is omitted. */
const DEFAULT_OUTPUT = 'dist/npm'

/**
 * Check one member's expected tarball and its published files.
 * @param family - The release family being packed.
 * @param member - The member to pack.
 * @param destination - absolute output directory.
 * @returns The tarball filename.
 */
function validatePackedMember(family: ReleaseFamily, member: ReleaseMember, destination: string): string {
  const filename = tarballName(member)
  const tarball = join(destination, filename)
  if (!existsSync(tarball)) throw new Error(`${member.name} produced no tarball at ${tarball}`)
  family.validatePayload(member, tarballFiles(tarball))
  family.validatePackedManifest(member, packedManifest(tarball))
  return filename
}

/**
 * The selected member that publishes documentation a complete build stages, if the family has one.
 * @param family - Release family about to be packed.
 * @param members - Exact public members being packed.
 * @returns The member, or `undefined` for a family without a staged payload.
 */
function stagedDocsMember(family: ReleaseFamily, members: readonly ReleaseMember[]): ReleaseMember | undefined {
  if (!family.requiresStagedDshDocs) return undefined
  return members.find(member => member.name === family.installedEntry?.packageName)
}

/**
 * Refuse to pack the package that publishes documentation a build stages when its tree is not staged.
 * @param family - Release family about to be packed.
 * @param root - Repository containing the family members.
 * @param member - The selected member that carries the staged tree.
 * @throws When the member's own `docs/` lacks the tree a complete build stages into it.
 */
function requireBuildProducts(family: ReleaseFamily, root: string, member: ReleaseMember | undefined): void {
  if (member === undefined || existsSync(join(root, member.directory, 'docs', 'upgrade-guide', 'README.md'))) return
  throw new Error(`release pack: ${family.id} publishes the @deepseek-ai/dsh documentation, and no build staged it into ${resolve(root, member.directory, 'docs')}; run pnpm run build:official (or pnpm run build), then pack again`)
}

/**
 * Pack every member with one pnpm invocation and validate the result.
 * @param family - Release family whose payload checks apply to every tarball.
 * @param members - Exact public members in the recorded publish order.
 * @param destination - Absolute output directory.
 * @param concurrency - Maximum active package packs.
 * @returns Validated tarball filenames in publish order.
 * @throws When a member has no tarball, or its tarball fails the family's payload rules.
 */
async function packMembers(
  family: ReleaseFamily, members: readonly ReleaseMember[], destination: string, concurrency: number,
): Promise<string[]> {
  if (members.length === 0) return []
  const invocation = pnpmInvocation([
    'pack',
    '--recursive',
    `--workspace-concurrency=${String(concurrency)}`,
    ...members.map(member => `--filter=./${member.directory}`),
    '--pack-destination', destination,
  ])
  await runConcurrent(invocation.command, invocation.args)
  requirePackedSet(family, members, destination)
  return members.map(member => validatePackedMember(family, member, destination))
}

/**
 * Require the output directory to hold exactly the family's member tarballs.
 *
 * pnpm chooses which projects it packs; this compares what it wrote with the
 * family's own member list, so a package outside the release set, or a member
 * pnpm skipped, fails the run before any publish order is recorded.
 * @param family - Release family being packed.
 * @param members - Exact public members expected in the output.
 * @param destination - Absolute output directory.
 * @throws When the directory's tarball names differ from the members' tarball names.
 */
function requirePackedSet(family: ReleaseFamily, members: readonly ReleaseMember[], destination: string): void {
  const produced = readdirSync(destination).filter(name => name.endsWith('.tgz')).sort()
  const expected = members.map(member => tarballName(member)).sort()
  const unexpected = produced.filter(name => !expected.includes(name))
  const missing = expected.filter(name => !produced.includes(name))
  if (unexpected.length === 0 && missing.length === 0) return
  const detail = [
    unexpected.length > 0 ? `packed outside the ${family.id} family: ${unexpected.join(', ')}` : '',
    missing.length > 0 ? `missing from the pack output: ${missing.join(', ')}` : '',
  ].filter(part => part !== '').join('; ')
  throw new Error(`release pack: ${detail}`)
}

/**
 * Resolve the maximum number of concurrent package packs.
 * @param raw - Optional decimal worker count from the packing command line.
 * @returns A positive integer, defaulting to one.
 * @throws If the argument is not a positive safe integer in decimal form.
 */
export function parsePackConcurrency(raw: string | undefined): number {
  if (raw === undefined) return 1
  const parsed = Number.parseInt(raw, 10)
  if (!Number.isSafeInteger(parsed) || parsed < 1 || String(parsed) !== raw) {
    throw new Error(`--concurrency must be a positive integer, got ${JSON.stringify(raw)}`)
  }
  return parsed
}

/**
 * Replace a staging directory with validated family tarballs without a publication record.
 * The caller must verify any client build profile and artifact hashes its packaging mode requires.
 * @param root - Repository containing the family members.
 * @param family - Package selection, version, and payload policy.
 * @param destination - Absolute staging directory owned by this packing invocation.
 * @param concurrency - Validated maximum number of concurrent package packs.
 * @returns Tarball filenames in publish order, after every package passes validation.
 */
export async function packFamilyMembers(
  root: string, family: ReleaseFamily, destination: string, concurrency: number,
): Promise<string[]> {
  const members = family.publishOrder(family.members(root)).order
  family.verifyVersions(members)
  requireBuildProducts(family, root, stagedDocsMember(family, members))
  rmSync(destination, { recursive: true, force: true })
  mkdirSync(destination, { recursive: true })
  return packMembers(family, members, destination, concurrency)
}

/** Pack the family named by `--family` into `--out`. */
async function main(): Promise<void> {
  const { values } = parseArgs({
    options: { family: { type: 'string' }, out: { type: 'string' }, concurrency: { type: 'string' } },
    allowPositionals: false,
  })
  if (values.family === undefined) throw new Error('usage: pack.ts --family <dsh|vendor> [--out dist/npm] [--concurrency 1]')
  const concurrency = parsePackConcurrency(values.concurrency)

  const family = releaseFamily(values.family)
  const root = process.cwd()
  const destination = resolve(root, values.out ?? DEFAULT_OUTPUT)
  family.verifyBuildArtifacts(root)
  const order = await packFamilyMembers(root, family, destination, concurrency)
  writeFileSync(join(destination, PUBLISH_ORDER_FILE), `${order.join('\n')}\n`)

  console.log(`release pack: family ${family.id}, ${String(order.length)} tarball(s) in ${values.out ?? DEFAULT_OUTPUT}`)
}

if (isEntry(import.meta.url)) await main()
