/**
 * Point one npm dist-tag of the dsh packages at a released version.
 *
 *   plan   report what would change, for the person who approves it
 *   apply  move the tag
 *
 * npm moves a tag one package at a time, so for some minutes packages name
 * different versions. Both commands read what is left from the registry, and
 * running `apply` again continues an interrupted run. The workflow runs this file
 * with plain Node and no installed dependencies, so it may import only Node's own
 * modules and files that do the same
 * ([rationale](../../.agents/notes/implemented/process/2026-12-27-npm-oidc-publication.md)).
 */

import { resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { compareVersions } from './bump.ts'
import { releaseFamily, type ReleaseMember } from './families.ts'
import { isTransientFailure } from './npm-errors.ts'
import {
  bulletList, mapPackages, packageState, retryWrite, WRITE_SPACING_MS, writeActionsFile,
} from './oidc.ts'
import { attemptEchoed, isEntry } from './process.ts'

/** Dist-tags that releases use. */
const DIST_TAGS = ['latest', 'next', 'alpha', 'canary']

/** One package whose tag names another version than the release. */
interface TagChange {
  readonly name: string
  readonly from: string | undefined
  readonly to: string
}

/**
 * Order packages so that each one follows the packages it installs, using only their own manifests.
 * @param members - all packages of one release.
 * @returns The same packages in dependency order.
 */
function dependencyOrder(members: readonly ReleaseMember[]): ReleaseMember[] {
  const byName = new Map(members.map(member => [member.name, member]))
  const visited = new Set<ReleaseMember>()
  const ordered: ReleaseMember[] = []
  const visit = (member: ReleaseMember): void => {
    if (visited.has(member)) return
    visited.add(member)
    for (const section of ['dependencies', 'optionalDependencies']) {
      for (const name of Object.keys(member.manifest[section] ?? {})) {
        const dependency = byName.get(name)
        if (dependency !== undefined) visit(dependency)
      }
    }
    ordered.push(member)
  }
  for (const member of members) visit(member)
  return ordered
}

/**
 * Select the packages of a release, dependencies first.
 * @param root - checkout of the release tag.
 * @param release - git tag of the release.
 * @param only - package names to select, or none for all.
 * @returns The selected members in the order to move them.
 */
export function releasedMembers(root: string, release: string, only: readonly string[]): ReleaseMember[] {
  const family = releaseFamily('dsh')
  const members = family.members(root)
  const other = members.find(member => family.tagFor(member) !== release)
  if (other !== undefined) throw new Error(`the checkout of ${release} contains ${other.name}@${other.version}, which ${family.tagFor(other)} releases`)
  const unknown = only.filter(name => !members.some(member => member.name === name))
  if (unknown.length > 0) throw new Error(`not part of ${release}:\n${bulletList(unknown)}`)
  return dependencyOrder(members).filter(member => only.length === 0 || only.includes(member.name))
}

/** Read which packages still need the tag moved. Fails when npm lacks any released version. */
async function remainingChanges(members: readonly ReleaseMember[], tag: string): Promise<TagChange[]> {
  const states = await mapPackages(members, async member => ({ member, state: await packageState(member.name) }))
  const missing = states.filter(({ member, state }) => !state.versions.includes(member.version))
  if (missing.length > 0) {
    throw new Error(`npm does not have these versions, so no tag was moved:\n${bulletList(missing.map(({ member }) => `${member.name}@${member.version}`))}`)
  }
  return states
    .map(({ member, state }) => ({ name: member.name, from: state.distTags[tag], to: member.version }))
    .filter(change => change.from !== change.to)
}

function changeTable(changes: readonly TagChange[]): string {
  return ['| 包 | 现在 | 切到 |', '|---|---|---|', ...changes.map(change => `| \`${change.name}\` | ${change.from ?? '无'} | ${change.to} |`)].join('\n')
}

/**
 * Report the changes as job outputs and a summary.
 * @param members - packages to move.
 * @param tag - npm dist-tag.
 * @param release - git tag of the release.
 */
export async function plan(members: readonly ReleaseMember[], tag: string, release: string): Promise<void> {
  const changes = await remainingChanges(members, tag)
  const downgrades = changes.filter(change => change.from !== undefined && compareVersions(change.from, change.to) > 0)
  writeActionsFile('GITHUB_OUTPUT', `changes=${String(changes.length)}\n`)
  console.log(`dist-tag: ${tag} -> ${release}: ${String(changes.length)} of ${String(members.length)} package(s) change, ${String(downgrades.length)} to a lower version`)
  writeActionsFile('GITHUB_STEP_SUMMARY', [
    `## 把 \`${tag}\` 切到 \`${release}\`：${String(changes.length)} 个包要改，${String(members.length - changes.length)} 个已经正确`,
    '',
    ...downgrades.length === 0 ? [] : [`> [!WARNING]\n> **${String(downgrades.length)} 个包会降级**，它们现在指向更高的版本。`, '', changeTable(downgrades), ''],
    ...changes.length === 0 ? [] : ['批准 `npm-stage` 后开始切换。', '', `<details><summary>全部改动</summary>\n\n${changeTable(changes)}\n\n</details>`, ''],
  ].join('\n'))
}

/**
 * Move the tag of every package that still names another version, higher or lower.
 * @param members - packages to move, in order.
 * @param tag - npm dist-tag.
 */
export async function apply(members: readonly ReleaseMember[], tag: string): Promise<void> {
  const changes = await remainingChanges(members, tag)
  const failed: string[] = []
  for (const [index, change] of changes.entries()) {
    if (index > 0) await sleep(WRITE_SPACING_MS)
    const result = await retryWrite(() => attemptEchoed('npm', ['dist-tag', 'add', `${change.name}@${change.to}`, tag]), true)
    if (result.status === 0) {
      console.log(`dist-tag: [${String(index + 1)}/${String(changes.length)}] ${change.name} ${change.from ?? 'none'} -> ${change.to}`)
    } else if (isTransientFailure(result.stderr)) {
      failed.push(change.name)
    } else {
      throw new Error(`npm refused to move ${tag} of ${change.name}, after ${String(index - failed.length)} of ${String(changes.length)}.`
        + ` Check that NPM_STAGE_TOKEN in the npm-stage environment has not expired and may write to this package, then re-run the failed job.\n${result.stderr}`)
    }
  }

  if (failed.length > 0) throw new Error(`npm kept failing for these packages; re-run the failed job:\n${bulletList(failed)}`)
  console.log(`dist-tag: ${tag} moved for ${String(changes.length)} package(s)`)
}

async function main(): Promise<void> {
  const { values, positionals: [command] } = parseArgs({
    options: {
      release: { type: 'string', default: '' },
      root: { type: 'string', default: '' },
      tag: { type: 'string', default: '' },
      packages: { type: 'string', default: '' },
    },
    allowPositionals: true,
  })
  if ((command !== 'plan' && command !== 'apply') || values.root === '') {
    throw new Error('usage: dist-tag.ts <plan|apply> --release <dsh-v...> --root <checkout of that tag> --tag <npm dist-tag> [--packages a,b]')
  }
  if (!DIST_TAGS.includes(values.tag)) throw new Error(`--tag must be one of ${DIST_TAGS.join(', ')}`)
  const only = values.packages.split(/[\s,]+/u).filter(name => name !== '')
  const members = releasedMembers(resolve(values.root), values.release, only)
  if (command === 'plan') await plan(members, values.tag, values.release)
  else await apply(members, values.tag)
}

if (isEntry(import.meta.url)) await main()
