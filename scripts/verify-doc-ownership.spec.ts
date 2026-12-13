import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import {
  auditDocOwnership,
  extractDirectReadmeLinks,
  extractSubsystemLinks,
  findDuplicatedPackageTreeInAgentsMd,
} from './verify-doc-ownership.ts'

const repoRoot = resolve(import.meta.dirname, '..')

function writeFiles(rootDir: string, files: Readonly<Record<string, string>>): void {
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(rootDir, rel)
    mkdirSync(dirname(abs), { recursive: true })
    writeFileSync(abs, content, 'utf8')
  }
}

function makeValidRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-doc-ownership-'))
  onTestFinished(() => { rmSync(dir, { recursive: true, force: true }) })
  writeFiles(dir, {
    'AGENTS.md': [
      '# AGENTS.md',
      '',
      '```',
      'packages/    @deepseek-ai/dsh-<pkg> workspaces (packages/README.md)',
      'docs/        Documentation',
      '```',
      '',
    ].join('\n'),
    'packages/README.md': [
      '# Packages',
      '',
      '| Group | Role |',
      '|---|---|',
      '| [`core/`](core/README.md) | Core spine |',
      '| [`util/`](util/README.md) | Shared utilities |',
      '',
    ].join('\n'),
    'packages/core/README.md': [
      '# packages/core',
      '',
      '- [`agent/`](agent/README.md)',
      '- [`session/`](session/README.md#overview)',
      '- [Cross-group](../util/brand/README.md)',
      '',
    ].join('\n'),
    'packages/core/agent/package.json': '{"name":"@deepseek-ai/dsh-agent"}\n',
    'packages/core/session/package.json': '{"name":"@deepseek-ai/dsh-session"}\n',
    'packages/util/README.md': [
      '# packages/util',
      '',
      '- [`brand/`](./brand/README.md)',
      '',
    ].join('\n'),
    'packages/util/brand/package.json': '{"name":"@deepseek-ai/dsh-brand"}\n',
    'docs/subsystems/README.md': [
      '# Subsystems',
      '',
      'English | [中文](README.zh.md)',
      '',
      '- [core.md](core.md)',
      '- [session.md](./session.md#events)',
      '',
    ].join('\n'),
    'docs/subsystems/core.md': '# Core\n',
    'docs/subsystems/core.zh.md': '# 核心\n',
    'docs/subsystems/session.md': '# Session\n',
    'docs/subsystems/session.zh.md': '# 会话\n',
  })
  return dir
}

describe('verify-doc-ownership helpers', () => {
  it('extracts direct child README links including reference-style links while ignoring code blocks, unreferenced definitions, parent links, and Chinese counterparts', () => {
    const md = [
      '```md',
      '[fake](ignored/README.md)',
      '```',
      '',
      '[alpha](alpha/README.md)',
      '[beta](./beta/README.md#section)',
      '[delta][delta-doc]',
      '[cross](../other/gamma/README.md)',
      '[zh](alpha/README.zh.md)',
      '[deep](alpha/nested/README.md)',
      '',
      '[delta-doc]: delta/README.md#summary',
      '[unused-doc]: unused/README.md',
    ].join('\n')
    expect(extractDirectReadmeLinks(md)).toEqual(['alpha', 'beta', 'delta'])
  })

  it('extracts direct English subsystem links including reference-style links while ignoring README, Chinese counterparts, unreferenced definitions, and external paths', () => {
    const md = [
      'English | [中文](README.zh.md)',
      '[Core](core.md)',
      '[Tools](./tools.md#pipeline)',
      '[Sandbox][sandbox-doc]',
      '[Self](README.md)',
      '[Core ZH](core.zh.md)',
      '[Arch](../architecture.md)',
      '',
      '[sandbox-doc]: ./sandbox.md',
      '[unused-sub]: unused.md',
    ].join('\n')
    expect(extractSubsystemLinks(md)).toEqual(['core.md', 'sandbox.md', 'tools.md'])
  })

  it('rejects a duplicated packages/ group tree in code blocks and nested lists', () => {
    const codeBlock = [
      '```',
      'packages/    workspaces',
      '  core/      spine',
      '  fs/        files',
      '  util/      helpers',
      'docs/        docs',
      '```',
    ].join('\n')
    expect(findDuplicatedPackageTreeInAgentsMd(codeBlock)).toHaveLength(1)

    const nestedList = [
      '- `packages/` workspaces:',
      '  - `core/` spine',
      '  - `fs/` files',
      '  - `util/` helpers',
    ].join('\n')
    expect(findDuplicatedPackageTreeInAgentsMd(nestedList)).toHaveLength(1)
  })

  it('allows fewer than 3 indented entries under packages/ and unrelated indented trees', () => {
    const twoGroups = [
      '```',
      'packages/    workspaces',
      '  core/      spine',
      '  util/      helpers',
      '```',
    ].join('\n')
    expect(findDuplicatedPackageTreeInAgentsMd(twoGroups)).toEqual([])

    const otherDir = [
      '```',
      'docs/        documentation',
      '  user/      guides',
      '  cookbook/  how-tos',
      '  subsystems/ references',
      '```',
    ].join('\n')
    expect(findDuplicatedPackageTreeInAgentsMd(otherDir)).toEqual([])
  })
})

describe('auditDocOwnership', () => {
  it('passes on a valid fixture repository and on the real repository', () => {
    const valid = makeValidRepo()
    expect(auditDocOwnership(valid)).toEqual({
      groups: 2,
      packages: 3,
      subsystems: 2,
      violations: [],
    })

    const real = auditDocOwnership(repoRoot)
    expect(real.groups).toBeGreaterThan(0)
    expect(real.packages).toBeGreaterThan(0)
    expect(real.subsystems).toBeGreaterThan(0)
    expect(real.violations).toEqual([])
  })

  it('rejects missing and stale package groups in packages/README.md', () => {
    const dir = makeValidRepo()
    writeFiles(dir, {
      'packages/README.md': '# Packages\n\n- [`core/`](core/README.md)\n- [`ghost/`](ghost/README.md)\n',
    })
    const audit = auditDocOwnership(dir)
    expect(audit.violations).toEqual([
      'packages/README.md: missing package group link (util/README.md)',
      'packages/README.md: stale package group link (ghost/README.md) has no package manifest',
    ])
  })

  it('rejects a duplicated packages/ tree in root AGENTS.md', () => {
    const dir = makeValidRepo()
    writeFiles(dir, {
      'AGENTS.md': [
        '# AGENTS.md',
        '',
        '```',
        'packages/  workspaces',
        '  core/    spine',
        '  fs/      files',
        '  util/    helpers',
        '```',
      ].join('\n'),
    })
    const audit = auditDocOwnership(dir)
    expect(audit.violations).toHaveLength(1)
    expect(audit.violations[0]).toContain('AGENTS.md:')
    expect(audit.violations[0]).toContain('packages/README.md')
  })

  it('rejects missing and stale package links in packages/<group>/README.md', () => {
    const dir = makeValidRepo()
    writeFiles(dir, {
      'packages/core/README.md': '# packages/core\n\n- [`agent/`](agent/README.md)\n- [`deleted/`](deleted/README.md)\n',
    })
    const audit = auditDocOwnership(dir)
    expect(audit.violations).toEqual([
      'packages/core/README.md: missing package link (session/README.md)',
      'packages/core/README.md: stale package link (deleted/README.md) has no package.json',
    ])
  })

  it('rejects missing and stale subsystem links in docs/subsystems/README.md', () => {
    const dir = makeValidRepo()
    writeFiles(dir, {
      'docs/subsystems/README.md': '# Subsystems\n\n- [core.md](core.md)\n- [removed.md](removed.md)\n',
    })
    const audit = auditDocOwnership(dir)
    expect(audit.violations).toEqual([
      'docs/subsystems/README.md: missing subsystem link (session.md)',
      'docs/subsystems/README.md: stale subsystem link (removed.md) does not exist',
    ])
  })

  it('accepts reference-style Markdown links in index documents', () => {
    const dir = makeValidRepo()
    writeFiles(dir, {
      'packages/core/README.md': [
        '# packages/core',
        '',
        '- [`agent/`][agent-doc]',
        '- [`session/`][session-doc]',
        '',
        '[agent-doc]: agent/README.md',
        '[session-doc]: ./session/README.md#overview',
        '',
      ].join('\n'),
      'docs/subsystems/README.md': [
        '# Subsystems',
        '',
        '- [Core][core-sub]',
        '- [Session][session-sub]',
        '',
        '[core-sub]: core.md',
        '[session-sub]: ./session.md#events',
        '',
      ].join('\n'),
    })
    expect(auditDocOwnership(dir).violations).toEqual([])
  })

  it('guards against an empty corpus', () => {
    const empty = mkdtempSync(join(tmpdir(), 'dsh-doc-ownership-empty-'))
    onTestFinished(() => { rmSync(empty, { recursive: true, force: true }) })
    const audit = auditDocOwnership(empty)
    expect(audit.violations).toEqual(expect.arrayContaining([
      'packages/*/*/package.json: empty package corpus — verify scan root',
      'docs/subsystems/*.md: empty subsystem corpus — verify scan root',
    ]))
  })
})
