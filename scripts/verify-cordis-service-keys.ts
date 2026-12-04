/**
 * Enforce strict Cordis service key syntax across first-party source and YAML configs.
 *
 * Every Cordis service key must consist of one or more valid JavaScript identifiers joined by
 * `:` (for example `tools`, `remote:goals`, `connection:authentication`, `uiSession:sessionStatus`).
 * No other characters (such as `.`, `-`, `/`, whitespace, or empty segments) are permitted.
 * Vendored Cordis retains silent `.` -> `:` normalization (P19) for downstream compatibility, so
 * this static gate prevents first-party code and shipped compositions from introducing non-conforming
 * service keys.
 */

import { execFileSync } from 'node:child_process'
import { readFileSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseEntryYaml } from '@deepseek-ai/cordis-plugin-include'
import ts from 'typescript'
import { listInventorySources } from './baseline-inventory.ts'

const root = resolve(import.meta.dirname, '..')

/**
 * Files explicitly permitted to contain non-conforming service keys, keyed by repository path with
 * the reason. A stale exemption whose file no longer matches fails the gate.
 */
export const CORDIS_SERVICE_KEY_EXEMPTIONS: Readonly<Record<string, string>> = {
  'scripts/cordis-associate.spec.ts': 'tests P19 silent dot-to-colon service-key compatibility',
  'packages/experimental/im-telegram-store/src/index.ts': 'existing experimental telegram-store service key; tracked separately',
  'packages/experimental/im-telegram-store/tests/store.spec.ts': 'tests existing experimental telegram-store service key; tracked separately',
}

/** One non-conforming Cordis service key found in source or YAML. */
export interface CordisServiceKeyFinding {
  /** Repository-relative path with forward slashes. */
  file: string
  /** One-based line number (1 when YAML position is unavailable). */
  line: number
  /** Syntactic category where the offending key appeared. */
  kind: string
  /** The offending key or template snippet. */
  key: string
}

const IDENTIFIER_SEGMENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/u
/** A `ctx.get`/`ctx.set` call or `ctx[name]` read, the only service-key surface with no declaration keyword. */
const SERVICE_READ_SURFACE = /(?:[A-Za-z_$]*[Cc]tx|[A-Za-z_$]*[Cc]ontext)\s*(?:\.(?:get|set)\s*\(|\[)/u
const CONTEXT_RECEIVER = /(?:^|\.)(?:ctx|scope|root|child|parent|owner|reflect|provider|context)$/i
const NON_CONTEXT_PROVIDE_RECEIVER = /(?:^|\.)(?:sources|sessions|slots|store|cache|map|set|records|registry|table)$/i
const CORDIS_CONFIG_YAML = /(?:^|\/)(?:cordis(?:\.[^/]+)?\.yml|[^/]+\.(?:patch|overlay)\.yml)$/u

/**
 * Check whether `key` is a valid Cordis service key: one or more JavaScript identifiers joined by `:`.
 * @param key - candidate service key.
 * @returns `true` when splitting `key` on `:` yields non-empty valid JS identifiers only.
 */
export function isValidCordisServiceKey(key: string): boolean {
  return key.length > 0 && key.split(':').every(segment => IDENTIFIER_SEGMENT.test(segment))
}

function lineOf(source: ts.SourceFile, node: ts.Node): number {
  return source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1
}

function synthesizeTemplate(node: ts.TemplateExpression): string {
  let result = node.head.text
  for (const span of node.templateSpans) {
    result += `x${span.literal.text}`
  }
  return result
}

function propertyNameText(name: ts.PropertyName): string | undefined {
  if (ts.isStringLiteral(name) || ts.isNoSubstitutionTemplateLiteral(name)) return name.text
  if (ts.isIdentifier(name)) return name.text
  return undefined
}

function isAgentInjectObject(node: ts.ObjectLiteralExpression): boolean {
  return node.properties.some(prop =>
    (ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop))
    && propertyNameText(prop.name) === 'content',
  )
}

function isCordisInjectHostObject(node: ts.ObjectLiteralExpression, source: ts.SourceFile): boolean {
  let hasPluginMarker = false
  for (const prop of node.properties) {
    if (!ts.isPropertyAssignment(prop) && !ts.isMethodDeclaration(prop) && !ts.isShorthandPropertyAssignment(prop)) continue
    const name = propertyNameText(prop.name)
    if (name === 'platform' || name === 'immediately' || name === 'external' || name === 'entry' || name === 'specifier') {
      return false
    }
    if (name === 'apply' || name === 'Config') hasPluginMarker = true
  }
  if (hasPluginMarker) return true
  const parent = node.parent
  if (ts.isCallExpression(parent)) {
    const callee = parent.expression.getText(source)
    return /(?:^|\.)(?:plugin|create|update|mount|mountEntry)$/u.test(callee)
  }
  return false
}

function collectKeyExpression(
  node: ts.Expression | undefined,
  source: ts.SourceFile,
  file: string,
  kind: string,
  findings: CordisServiceKeyFinding[],
  checkObjectValues = false,
): void {
  if (node === undefined) return
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node)) {
    collectKeyExpression(node.expression, source, file, kind, findings, checkObjectValues)
    return
  }
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    if (!isValidCordisServiceKey(node.text)) {
      findings.push({ file, line: lineOf(source, node), kind, key: node.text })
    }
    return
  }
  if (ts.isTemplateExpression(node)) {
    if (!isValidCordisServiceKey(synthesizeTemplate(node))) {
      findings.push({ file, line: lineOf(source, node), kind, key: node.getText(source) })
    }
    return
  }
  if (ts.isArrayLiteralExpression(node)) {
    for (const element of node.elements) {
      if (ts.isExpression(element)) collectKeyExpression(element, source, file, kind, findings, false)
    }
    return
  }
  if (ts.isObjectLiteralExpression(node)) {
    for (const prop of node.properties) {
      if (ts.isPropertyAssignment(prop)) {
        const key = propertyNameText(prop.name)
        if (!checkObjectValues && key !== undefined && !isValidCordisServiceKey(key)) {
          findings.push({ file, line: lineOf(source, prop), kind, key })
        }
        if (checkObjectValues) {
          collectKeyExpression(prop.initializer, source, file, `${kind} target`, findings, false)
        }
      } else if (ts.isShorthandPropertyAssignment(prop)) {
        if (!checkObjectValues && !isValidCordisServiceKey(prop.name.text)) {
          findings.push({ file, line: lineOf(source, prop), kind, key: prop.name.text })
        }
      }
    }
  }
}

function collectContextAugmentationKeys(
  block: ts.ModuleBlock,
  source: ts.SourceFile,
  file: string,
  findings: CordisServiceKeyFinding[],
): void {
  for (const stmt of block.statements) {
    if (!ts.isInterfaceDeclaration(stmt) || stmt.name.text !== 'Context') continue
    for (const member of stmt.members) {
      if (!ts.isPropertySignature(member)) continue
      if (ts.isStringLiteral(member.name) && !isValidCordisServiceKey(member.name.text)) {
        findings.push({
          file,
          line: lineOf(source, member.name),
          kind: 'Context augmentation',
          key: member.name.text,
        })
      }
    }
  }
}

/**
 * Find non-conforming Cordis service keys in one TypeScript/JavaScript source file.
 * @param file - repository-relative path with forward slashes.
 * @param text - source file contents.
 * @returns findings in AST traversal order.
 */
export function findInvalidCordisServiceKeys(file: string, text: string): CordisServiceKeyFinding[] {
  const normalized = file.replaceAll('\\', '/')
  // Skip files with no service-key surface at all: declarations, plus the
  // `ctx.get()` / `ctx.set()` / `ctx[name]` reads that provider-side code makes
  // without any declaration keyword.
  if (!/(?:inject|provide|accessor|mixin|intercept|isolate|super\(|Context|@Inject)/u.test(text)
    && !SERVICE_READ_SURFACE.test(text)) {
    return []
  }
  const source = ts.createSourceFile(`/${normalized}`, text, ts.ScriptTarget.Latest, true)
  const findings: CordisServiceKeyFinding[] = []

  const visit = (node: ts.Node): void => {
    if (ts.isModuleDeclaration(node) && ts.isStringLiteral(node.name)
      && (node.name.text === '@deepseek-ai/cordis' || node.name.text === './context.ts')
      && node.body !== undefined && ts.isModuleBlock(node.body)) {
      collectContextAugmentationKeys(node.body, source, normalized, findings)
    }

    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)
      && (node.name.text === 'inject' || node.name.text.endsWith('_INJECT'))
      && node.initializer !== undefined) {
      collectKeyExpression(node.initializer, source, normalized, `const ${node.name.text}`, findings)
    }

    if (ts.isPropertyDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === 'inject'
      && node.initializer !== undefined) {
      collectKeyExpression(node.initializer, source, normalized, 'static inject', findings)
    }

    if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name) && node.name.text === 'inject'
      && ts.isObjectLiteralExpression(node.parent) && isCordisInjectHostObject(node.parent, source)) {
      if (ts.isArrayLiteralExpression(node.initializer) || ts.isObjectLiteralExpression(node.initializer)) {
        collectKeyExpression(node.initializer, source, normalized, 'plugin inject', findings)
      }
    }

    if (ts.isDecorator(node) && ts.isCallExpression(node.expression)
      && ts.isIdentifier(node.expression.expression) && node.expression.expression.text === 'Inject'
      && node.expression.arguments.length >= 1) {
      collectKeyExpression(node.expression.arguments[0], source, normalized, '@Inject', findings)
    }

    if (ts.isCallExpression(node)) {
      const firstArg = node.arguments[0]
      if (node.expression.kind === ts.SyntaxKind.SuperKeyword && node.arguments.length >= 2 && firstArg !== undefined) {
        const arg0 = firstArg.getText(source)
        if (/ctx|context/iu.test(arg0)) {
          collectKeyExpression(node.arguments[1], source, normalized, 'super(ctx, name)', findings)
        }
      } else if (ts.isPropertyAccessExpression(node.expression) && firstArg !== undefined) {
        const method = node.expression.name.text
        const receiver = node.expression.expression.getText(source)
        if ((method === 'provide' || method === 'accessor' || method === 'isolate')
          && !NON_CONTEXT_PROVIDE_RECEIVER.test(receiver)) {
          collectKeyExpression(firstArg, source, normalized, `ctx.${method}`, findings)
        } else if (method === 'intercept'
          && node.arguments.length === 2
          && !NON_CONTEXT_PROVIDE_RECEIVER.test(receiver)) {
          // Cordis `ctx.intercept(name, config)` takes exactly two arguments; a router or route
          // intercept such as `connection.rpc.intercept('/api', dispatch, handler)` takes more.
          collectKeyExpression(firstArg, source, normalized, 'ctx.intercept', findings)
        } else if (method === 'mixin' && node.arguments.length >= 2 && CONTEXT_RECEIVER.test(receiver)) {
          collectKeyExpression(firstArg, source, normalized, 'ctx.mixin source', findings)
          collectKeyExpression(node.arguments[1], source, normalized, 'ctx.mixin', findings, true)
        } else if (method === 'inject') {
          const isArray = ts.isArrayLiteralExpression(firstArg)
          const isObject = ts.isObjectLiteralExpression(firstArg) && !isAgentInjectObject(firstArg)
          if ((isArray || isObject) && !/(?:^|\.)(?:slots|agent|agents|session)$/iu.test(receiver)) {
            collectKeyExpression(firstArg, source, normalized, 'ctx.inject', findings)
          }
        } else if ((method === 'get' || method === 'set') && CONTEXT_RECEIVER.test(receiver)) {
          collectKeyExpression(firstArg, source, normalized, `ctx.${method}`, findings)
        }
      }
    }

    if (ts.isElementAccessExpression(node)) {
      const receiver = node.expression.getText(source)
      if (CONTEXT_RECEIVER.test(receiver)) {
        collectKeyExpression(node.argumentExpression, source, normalized, 'ctx[key]', findings)
      }
    }

    ts.forEachChild(node, visit)
  }

  visit(source)
  return findings
}

function collectYamlEntries(value: unknown, file: string, findings: CordisServiceKeyFinding[]): void {
  if (Array.isArray(value)) {
    for (const item of value) collectYamlEntries(item, file, findings)
    return
  }
  if (typeof value !== 'object' || value === null) return
  const record = value as Record<string, unknown>

  const checkServiceListOrMap = (field: unknown, kind: string): void => {
    if (Array.isArray(field)) {
      for (const item of field) {
        if (typeof item === 'string' && !isValidCordisServiceKey(item)) {
          findings.push({ file, line: 1, kind, key: item })
        }
      }
    } else if (typeof field === 'object' && field !== null) {
      for (const key of Object.keys(field)) {
        if (!isValidCordisServiceKey(key)) findings.push({ file, line: 1, kind, key })
      }
    }
  }

  checkServiceListOrMap(record.inject, 'yaml inject')
  checkServiceListOrMap(record.isolate, 'yaml isolate')
  checkServiceListOrMap(record.intercept, 'yaml intercept')

  if (Array.isArray(record.config)) collectYamlEntries(record.config, file, findings)
  if (Array.isArray(record.insert)) collectYamlEntries(record.insert, file, findings)
  if (typeof record.config === 'object' && record.config !== null) {
    const { plugins, patches } = record.config as Record<string, unknown>
    if (Array.isArray(plugins)) collectYamlEntries(plugins, file, findings)
    if (Array.isArray(patches)) collectYamlEntries(patches, file, findings)
  }
  if (record.value !== undefined) collectYamlEntries(record.value, file, findings)
}

/**
 * Find non-conforming Cordis service keys inside one Cordis YAML configuration file.
 * @param file - repository-relative path with forward slashes.
 * @param text - YAML file contents.
 * @returns findings discovered in `inject`, `isolate`, or `intercept` fields.
 */
export function findInvalidYamlServiceKeys(file: string, text: string): CordisServiceKeyFinding[] {
  const normalized = file.replaceAll('\\', '/')
  if (!/(?:inject|isolate|intercept)\s*:/u.test(text)) return []
  let parsed: unknown
  try {
    parsed = parseEntryYaml(text)
  } catch {
    // YAML this parser rejects is outside this check. `verify-cordis-config` reports parse
    // failures for `**/*cordis*.yml` only, not for `*.patch.yml` / `*.overlay.yml`.
    return []
  }
  const findings: CordisServiceKeyFinding[] = []
  collectYamlEntries(parsed, normalized, findings)
  return findings
}

function listConfigYamls(repoRoot: string): string[] {
  const output = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], {
    cwd: repoRoot,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
  return output.split(/\r?\n/u)
    .map(line => line.replaceAll('\\', '/'))
    .filter(file => CORDIS_CONFIG_YAML.test(file) && !file.startsWith('vendor/'))
    .filter((file) => {
      try { return statSync(resolve(repoRoot, file)).isFile() } catch (error) {
        // Deleted working-tree entries may still appear in `git ls-files --cached`.
        void error
        return false
      }
    })
    .sort()
}

/**
 * Scan all first-party source and Cordis YAML files for non-conforming Cordis service keys.
 * @param repoRoot - repository root containing the Git index.
 * @param exemptions - repository paths exempt from rejection, each of which must still match.
 * @returns every non-exempt finding.
 * @throws if discovery omits required areas or an exempt file no longer matches.
 */
export function scanInvalidCordisServiceKeys(
  repoRoot: string,
  exemptions: Readonly<Record<string, string>> = CORDIS_SERVICE_KEY_EXEMPTIONS,
): CordisServiceKeyFinding[] {
  const sources = listInventorySources(repoRoot, 'verify-cordis-service-keys')
  const yamls = listConfigYamls(repoRoot)
  if (yamls.length === 0) {
    throw new Error('verify-cordis-service-keys: YAML corpus is empty; expected shipped cordis*.yml files')
  }

  const findings: CordisServiceKeyFinding[] = []
  for (const file of sources) {
    findings.push(...findInvalidCordisServiceKeys(file, readFileSync(resolve(repoRoot, file), 'utf8')))
  }
  for (const file of yamls) {
    findings.push(...findInvalidYamlServiceKeys(file, readFileSync(resolve(repoRoot, file), 'utf8')))
  }

  for (const file of Object.keys(exemptions)) {
    if (!findings.some(finding => finding.file === file)) {
      throw new Error(`verify-cordis-service-keys: exempt file ${file} no longer has non-conforming service keys; remove its exemption`)
    }
  }
  return findings.filter(finding => !Object.hasOwn(exemptions, finding.file))
}

/**
 * Enforce that every first-party source and Cordis YAML service key is `:`-joined JS identifiers.
 * @param repoRoot - repository root to scan.
 * @param exemptions - exempt paths (defaults to {@link CORDIS_SERVICE_KEY_EXEMPTIONS}).
 * @throws if any non-exempt invalid service key is found or any exemption is stale.
 */
export function verifyCordisServiceKeys(
  repoRoot: string = root,
  exemptions: Readonly<Record<string, string>> = CORDIS_SERVICE_KEY_EXEMPTIONS,
): void {
  const findings = scanInvalidCordisServiceKeys(repoRoot, exemptions)
  if (findings.length > 0) {
    const details = findings
      .map(f => `  ${f.file}:${String(f.line)} [${f.kind}] ${JSON.stringify(f.key)}`)
      .join('\n')
    throw new Error(
      'verify-cordis-service-keys: Cordis service keys must be valid JS identifiers joined by `:`'
      + ` (e.g. \`remote:goals\`, \`connection:authentication\`, \`uiSession:sessionStatus\`):\n${details}`,
    )
  }
  console.log('verify-cordis-service-keys: ok (all Cordis service keys are valid colon-joined identifiers).')
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  verifyCordisServiceKeys()
}
