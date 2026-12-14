/**
 * Enforce single-home ownership of package-group maps, package maps, and
 * subsystem indexes:
 * 1. `packages/README.md` is a bijection with tracked `packages/<group>/`
 *    directories containing at least one package manifest.
 * 2. Root `AGENTS.md` does not duplicate a `packages/` subdirectory tree.
 * 3. Every `packages/<group>/README.md` is a bijection with its direct
 *    `packages/<group>/<pkg>/package.json` packages.
 * 4. `docs/subsystems/README.md` is a bijection with English
 *    `docs/subsystems/<name>.md` pages.
 */

import { existsSync, globSync, readFileSync } from 'node:fs'
import { resolve, sep } from 'node:path'
import type { Nodes } from 'mdast'
import { parseMarkdown, splitMarkdownUrlTarget, visitMarkdown } from './markdown.ts'

const root = resolve(import.meta.dirname, '..')

/** Result of auditing single-home documentation ownership across one repository tree. */
export interface DocOwnershipAudit {
  /** Number of package groups discovered from `packages/<group>/<pkg>/package.json`. */
  readonly groups: number
  /** Number of packages discovered from `packages/<group>/<pkg>/package.json`. */
  readonly packages: number
  /** Number of English subsystem pages discovered under `docs/subsystems/`. */
  readonly subsystems: number
  /** Actionable ownership violations. */
  readonly violations: readonly string[]
}

/** Normalize one filesystem glob path to repository slash form. */
function normalize(path: string): string {
  return path.split(sep).join('/')
}

/** Collect every active link URL in a Markdown document, resolving referenced definitions. */
function collectActiveLinkUrls(source: string): string[] {
  const urls: string[] = []
  const referenceIds: string[] = []
  const definitions = new Map<string, string>()
  visitMarkdown(parseMarkdown(source), (node) => {
    if (node.type === 'link') {
      urls.push(node.url)
    } else if (node.type === 'linkReference') {
      referenceIds.push(node.identifier)
    } else if (node.type === 'definition' && !definitions.has(node.identifier)) {
      definitions.set(node.identifier, node.url)
    }
  })
  for (const id of referenceIds) {
    const resolved = definitions.get(id)
    if (resolved !== undefined) urls.push(resolved)
  }
  return urls
}

/**
 * Extract sorted unique direct child directory names linked as `(<dir>/README.md)`
 * from one Markdown document using syntax-aware AST traversal (inline and reference links).
 * @param source - Markdown source to inspect.
 * @returns sorted unique child directory names linked to `README.md`.
 */
export function extractDirectReadmeLinks(source: string): string[] {
  const dirs = new Set<string>()
  for (const url of collectActiveLinkUrls(source)) {
    const { path } = splitMarkdownUrlTarget(url)
    const match = /^(?:\.\/)?([a-z0-9-]+)\/README\.md$/.exec(path)
    if (match?.[1] !== undefined) dirs.add(match[1])
  }
  return [...dirs].sort()
}

/**
 * Extract sorted unique English subsystem page filenames linked directly from
 * `docs/subsystems/README.md`, excluding `README.md` and `*.zh.md` (inline and reference links).
 * @param source - Markdown source to inspect.
 * @returns sorted unique subsystem filenames (for example `core.md`).
 */
export function extractSubsystemLinks(source: string): string[] {
  const pages = new Set<string>()
  for (const url of collectActiveLinkUrls(source)) {
    const { path } = splitMarkdownUrlTarget(url)
    const match = /^(?:\.\/)?([a-z0-9-]+\.md)$/.exec(path)
    const file = match?.[1]
    if (file !== undefined && file !== 'README.md' && !file.endsWith('.zh.md')) {
      pages.add(file)
    }
  }
  return [...pages].sort()
}

/** Extract rendered plain text from one Markdown node for structural list checks. */
function plainText(node: Nodes): string {
  if (node.type === 'text' || node.type === 'inlineCode') return node.value
  if ('children' in node) return node.children.map(child => plainText(child)).join('')
  return ''
}

/**
 * Detect a duplicated `packages/` subdirectory tree in root `AGENTS.md`.
 * Rejects any fenced/indented code block or nested Markdown list that places
 * `minIndentedGroups` or more `<group>/` entries directly under `packages/`.
 * @param source - Markdown contents of root `AGENTS.md`.
 * @param minIndentedGroups - minimum indented `<group>/` entries under `packages/` that trigger a violation.
 * @returns list of violation descriptions; empty when `AGENTS.md` defers to `packages/README.md`.
 */
export function findDuplicatedPackageTreeInAgentsMd(source: string, minIndentedGroups = 3): string[] {
  const violations: string[] = []
  visitMarkdown(parseMarkdown(source), (node) => {
    if (node.type === 'code') {
      const lines = node.value.split(/\r?\n/)
      for (let i = 0; i < lines.length; i += 1) {
        const headerMatch = /^([ \t]*)packages\/(?:\s|$)/.exec(lines[i] ?? '')
        if (headerMatch === null) continue
        const baseIndent = (headerMatch[1] ?? '').length
        let count = 0
        for (let j = i + 1; j < lines.length; j += 1) {
          const line = lines[j] ?? ''
          if (line.trim() === '') continue
          const indentMatch = /^([ \t]*)/.exec(line)
          const indent = (indentMatch?.[1] ?? '').length
          if (indent <= baseIndent) break
          if (/^[ \t]+(?:[-*]\s+)?[a-z0-9-]+\/(?:\s|$)/.test(line)) count += 1
        }
        if (count >= minIndentedGroups) {
          violations.push(
            `lists ${String(count)} indented package group(s) under packages/ — link packages/README.md instead of duplicating the group tree`,
          )
        }
      }
      return
    }
    if (node.type === 'listItem') {
      const [firstChild, ...rest] = node.children
      if (firstChild === undefined || firstChild.type !== 'paragraph') return
      if (!/^packages\/(?:\s|$|:)/.test(plainText(firstChild).trim())) return
      let count = 0
      for (const child of rest) {
        if (child.type !== 'list') continue
        for (const item of child.children) {
          const itemHead = item.children[0]
          if (itemHead !== undefined && /^[a-z0-9-]+\/(?:\s|$|:)/.test(plainText(itemHead).trim())) {
            count += 1
          }
        }
      }
      if (count >= minIndentedGroups) {
        violations.push(
          `lists ${String(count)} nested package group(s) under packages/ — link packages/README.md instead of duplicating the group tree`,
        )
      }
    }
  })
  return violations
}

/**
 * Audit all four documentation-ownership invariants for one repository root.
 * @param scanRoot - repository root containing `AGENTS.md`, `packages/`, and `docs/subsystems/`.
 * @returns counts of checked entities and every actionable violation.
 */
export function auditDocOwnership(scanRoot: string = root): DocOwnershipAudit {
  const violations: string[] = []

  const manifests = globSync('packages/*/*/package.json', { cwd: scanRoot }).map(normalize).sort()
  if (manifests.length === 0) {
    violations.push('packages/*/*/package.json: empty package corpus — verify scan root')
  }

  const byGroup = new Map<string, string[]>()
  for (const manifest of manifests) {
    const [, group, pkg] = manifest.split('/')
    if (group === undefined || pkg === undefined) continue
    const list = byGroup.get(group) ?? []
    list.push(pkg)
    byGroup.set(group, list)
  }

  const discoveredGroups = [...byGroup.keys()].sort()

  // Rule 1: packages/README.md group bijection.
  const packagesReadmePath = resolve(scanRoot, 'packages/README.md')
  if (!existsSync(packagesReadmePath)) {
    violations.push('packages/README.md: missing top-level package-group map')
  } else {
    const linkedGroups = extractDirectReadmeLinks(readFileSync(packagesReadmePath, 'utf8'))
    const linkedSet = new Set(linkedGroups)
    for (const group of discoveredGroups) {
      if (!linkedSet.has(group)) {
        violations.push(`packages/README.md: missing package group link (${group}/README.md)`)
      }
    }
    for (const group of linkedGroups) {
      if (!byGroup.has(group)) {
        violations.push(`packages/README.md: stale package group link (${group}/README.md) has no package manifest`)
      }
    }
  }

  // Rule 2: No duplicated packages/ group tree in root AGENTS.md.
  const agentsPath = resolve(scanRoot, 'AGENTS.md')
  if (!existsSync(agentsPath)) {
    violations.push('AGENTS.md: missing root standing-orders file')
  } else {
    for (const issue of findDuplicatedPackageTreeInAgentsMd(readFileSync(agentsPath, 'utf8'))) {
      violations.push(`AGENTS.md: ${issue}`)
    }
  }

  // Rule 3: packages/<group>/README.md package bijection.
  for (const group of discoveredGroups) {
    const pkgs = [...new Set(byGroup.get(group) ?? [])].sort()
    const pkgSet = new Set(pkgs)
    const groupReadme = `packages/${group}/README.md`
    const groupReadmePath = resolve(scanRoot, groupReadme)
    if (!existsSync(groupReadmePath)) {
      violations.push(`${groupReadme}: missing group README for packages/${group}/`)
      continue
    }
    const linkedPkgs = extractDirectReadmeLinks(readFileSync(groupReadmePath, 'utf8'))
    const linkedSet = new Set(linkedPkgs)
    for (const pkg of pkgs) {
      if (!linkedSet.has(pkg)) {
        violations.push(`${groupReadme}: missing package link (${pkg}/README.md)`)
      }
    }
    for (const pkg of linkedPkgs) {
      if (!pkgSet.has(pkg)) {
        violations.push(`${groupReadme}: stale package link (${pkg}/README.md) has no package.json`)
      }
    }
  }

  // Rule 4: docs/subsystems/README.md subsystem bijection.
  const subsystemFiles = globSync('docs/subsystems/*.md', { cwd: scanRoot })
    .map(normalize)
    .map(file => file.slice('docs/subsystems/'.length))
    .filter(file => file !== 'README.md' && !file.endsWith('.zh.md'))
    .sort()
  if (subsystemFiles.length === 0) {
    violations.push('docs/subsystems/*.md: empty subsystem corpus — verify scan root')
  }
  const subsystemSet = new Set(subsystemFiles)
  const subsystemsReadmePath = resolve(scanRoot, 'docs/subsystems/README.md')
  if (!existsSync(subsystemsReadmePath)) {
    violations.push('docs/subsystems/README.md: missing subsystem index')
  } else {
    const linkedSubsystems = extractSubsystemLinks(readFileSync(subsystemsReadmePath, 'utf8'))
    const linkedSet = new Set(linkedSubsystems)
    for (const file of subsystemFiles) {
      if (!linkedSet.has(file)) {
        violations.push(`docs/subsystems/README.md: missing subsystem link (${file})`)
      }
    }
    for (const file of linkedSubsystems) {
      if (!subsystemSet.has(file)) {
        violations.push(`docs/subsystems/README.md: stale subsystem link (${file}) does not exist`)
      }
    }
  }

  return {
    groups: discoveredGroups.length,
    packages: manifests.length,
    subsystems: subsystemFiles.length,
    violations,
  }
}

/** Run the repository ownership audit as a standalone documentation gate. */
function main(): void {
  const audit = auditDocOwnership()
  if (audit.violations.length > 0) {
    console.error('verify-doc-ownership: documentation ownership violations found:')
    for (const violation of audit.violations) console.error(`  ${violation}`)
    process.exit(1)
  }
  console.log(
    `verify-doc-ownership: ${String(audit.groups)} group(s), ${String(audit.packages)} package(s),`
    + ` and ${String(audit.subsystems)} subsystem(s) verified.`,
  )
}

if (process.argv[1] !== undefined && import.meta.filename === resolve(process.argv[1])) {
  main()
}
