/** Compare named TypeScript declarations against package entry points without loading plugins. */
import ts from 'typescript'
import { posix } from 'node:path'
import { changedLines } from './git.ts'
import { object, record } from './json.ts'
import type { CaseTitle, Declaration, Patch, Ref, Report, Side, SourcePair, StorageMatch } from './types.ts'

const tsPath = /\.[cm]?[jt]sx?$/
const print = ts.createPrinter({ removeComments: true })
function text(node: ts.Node, source: ts.SourceFile) {
  return print.printNode(ts.EmitHint.Unspecified, node, source).trim().replace(/;$/, '')
}
function shape(node: ts.Node, source: ts.SourceFile) {
  if (ts.isClassDeclaration(node) || ts.isInterfaceDeclaration(node)) {
    return source.text.slice(node.getStart(source), node.members.pos).trim().replace(/\{$/, '').trim()
  }
  if (ts.isFunctionLike(node) && 'body' in node && node.body && ts.isBlock(node.body)) {
    return source.text.slice(node.getStart(source), (node.body as ts.Node).getStart(source)).trim()
  }
  if (ts.isPropertyDeclaration(node) || ts.isVariableDeclaration(node)) {
    if (node.type)
      return (
        node.name.getText(source) +
        (ts.isPropertyDeclaration(node) && node.questionToken ? '?' : '') +
        ': ' +
        text(node.type, source)
      )
    if (node.initializer) {
      const v = node.initializer
      if (ts.isArrowFunction(v) || ts.isFunctionExpression(v))
        return (
          node.name.getText(source) +
          '(' +
          v.parameters.map(p => text(p, source)).join(', ') +
          ')' +
          (v.type ? ': ' + text(v.type, source) : '')
        )
      if (!ts.isLiteralExpression(v)) return node.name.getText(source)
    }
  }
  return text(node, source)
}
// Manifest-only changes need the tree index for entry resolution, without parsing every package.
function exportedPaths(files: Map<string, string>, tree: ReadonlyMap<string, string>) {
  const entries = new Set<string>()
  const generated = new Map<string, string>()
  const missing: string[] = []
  for (const [file, body] of files) {
    if (!file.endsWith('/package.json')) continue
    let pkg: Record<string, unknown>
    try {
      pkg = object(JSON.parse(body))
    } catch (error) {
      if (!(error instanceof Error)) throw error
      missing.push(file)
      continue
    }
    const dir = posix.dirname(file)
    const candidates = new Set<unknown>([pkg.types])
    const outputs = new Set<string>()
    let primary = pkg.types
    if (record(pkg.exports)) {
      for (const [key, value] of Object.entries(pkg.exports)) {
        if (key.includes('*')) continue
        if (record(value)) {
          if (key === '.') primary = value.types ?? primary
          if ((key === './typert' && value.types === './lib/typert.host.d.ts') ||
            (key === './remote' && value.types === './lib/typert.remote-client.d.ts')) {
            outputs.add(posix.join(dir, value.types))
          } else candidates.add(value.types)
        } else if (typeof value === 'string' && tsPath.test(value)) candidates.add(value)
      }
    }
    let input: string | undefined
    for (const item of candidates) {
      if (typeof item !== 'string') continue
      const original = posix.join(dir, item)
      const rel = item.replace(/^\.\//, '').replace(/\.d\.([cm]?)ts$/, '.$1ts')
      const stem = posix.join(dir, rel.replace(/^lib\/(?:types\/)?/, 'src/'))
      const tsFile = stem.replace(/\.([mc]?)js$/, '.$1ts')
      const target = [original, stem, tsFile, tsFile.replace(/\.ts$/, '.tsx')].find(k => tree.has(k))
      if (!target) {
        missing.push(original)
        continue
      }
      if (item === primary) input = target
      if (files.has(target)) entries.add(target)
    }
    for (const output of outputs) {
      if (input) generated.set(output, input)
      else missing.push(output)
    }
  }
  return { entries, missing, generated }
}

/** Restrict module resolution to the Git blobs supplied by the caller. */
function programFor(files: Map<string, string>, tree: ReadonlyMap<string, string>) {
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    allowJs: true,
    allowImportingTsExtensions: true,
    jsx: ts.JsxEmit.Preserve,
    noLib: true,
    noEmit: true,
    types: [],
  }
  const paths = new Set([...files.keys()].filter(k => tsPath.test(k)))
  const host: ts.CompilerHost = {
    fileExists: k => paths.has(k),
    readFile: k => files.get(k),
    getSourceFile(k) {
      const src = files.get(k)
      return src === undefined ? undefined : ts.createSourceFile(k, src, ts.ScriptTarget.Latest, true)
    },
    getDefaultLibFileName: () => '',
    writeFile() {
      throw new Error('The review compiler is read only')
    },
    getCurrentDirectory: () => '',
    getCanonicalFileName: f => f,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => '\n',
    resolveModuleNameLiterals(names, containing) {
      return names.map(({ text: n }) => {
        if (!n.startsWith('.')) return { resolvedModule: undefined }
        const base = posix.join(posix.dirname(containing), n)
        const candidates = [
          base,
          base.replace(/\.js$/, '.ts'),
          base.replace(/\.js$/, '.tsx'),
          base + '.ts',
          base + '.tsx',
          base + '/index.ts',
          base + '/index.tsx',
        ]
        const resolvedFileName = candidates.find(k => paths.has(k))
        const extension = resolvedFileName?.endsWith('.tsx') ? ts.Extension.Tsx : ts.Extension.Ts
        return { resolvedModule: resolvedFileName ? { resolvedFileName, extension } : undefined }
      })
    },
  }
  const { entries, missing, generated } = exportedPaths(files, tree)
  const program = ts.createProgram([...paths], options, host)
  const checker = program.getTypeChecker(),
    visible = new Set<ts.Node>()
  for (const p of entries) {
    const source = program.getSourceFile(p)
    const symbol = source && checker.getSymbolAtLocation(source)
    if (!symbol) continue
    for (const ex of checker.getExportsOfModule(symbol)) {
      const target = ex.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(ex) : ex
      for (const d of target.declarations ?? []) visible.add(d)
    }
  }
  return { program, visible, missing, generated }
}

interface Item {
  name: string
  value: string
  source: Ref
  scope: Declaration['scope']
  form: Declaration['form']
  touched: boolean
}
function analyzeFile(
  source: ts.SourceFile,
  side: Side,
  f: Patch,
  file: number,
  visible: Set<ts.Node>,
  report: Report,
) {
  const titles: CaseTitle[] = [],
    symbols = new Map<string, Item>()
  const coordinates = [...f.hunks.flatMap(h => [...changedLines(h)])]
    .filter(l => l.side === side)
    .map(l => l.line)
  const line = (n: ts.Node) => source.getLineAndCharacterOfPosition(n.getStart(source)).line + 1
  const range = (n: ts.Node): [number, number] => [
    line(n),
    source.getLineAndCharacterOfPosition(n.end - 1).line + 1,
  ]
  function add(name: string, node: ts.Node, scope: Item['scope'], form: Declaration['form']) {
    const [start, end] = range(node)
    const hit = coordinates.find(n => n >= start && n <= end)
    let key = scope + ' ' + name,
      i = 1
    while (symbols.has(key)) key = scope + ' ' + name + '#' + String(++i)
    symbols.set(key, {
      name,
      value: shape(node, source),
      form,
      source: { file, side, line: hit ?? start },
      scope,
      touched: hit !== undefined,
    })
  }
  function expose(n: ts.Node, scope: Item['scope'], prefix = '') {
    if (!(
      ts.isInterfaceDeclaration(n) ||
      ts.isTypeAliasDeclaration(n) ||
      ts.isFunctionDeclaration(n) ||
      ts.isClassDeclaration(n) ||
      ts.isEnumDeclaration(n) ||
      ts.isVariableDeclaration(n)
    ))
      return
    const name = prefix + (n.name?.getText(source) ?? 'default')
    let form: Item['form'] = 'statement'
    if (ts.isClassDeclaration(n) || ts.isInterfaceDeclaration(n)) form = 'header'
    else if (ts.isVariableDeclaration(n)) form = 'binding'
    add(name, n, scope, form)
    if (ts.isClassDeclaration(n) || ts.isInterfaceDeclaration(n)) {
      for (const m of n.members) {
        if (m.name && ts.isPrivateIdentifier(m.name)) continue
        if (
          ts.canHaveModifiers(m) &&
          ts
            .getModifiers(m)
            ?.some(
              v => v.kind === ts.SyntaxKind.PrivateKeyword || v.kind === ts.SyntaxKind.ProtectedKeyword,
            )
        )
          continue
        let key = m.name?.getText(source) ?? '()'
        if (ts.isConstructorDeclaration(m)) key = 'constructor'
        if (ts.isIndexSignatureDeclaration(m)) key = '[index]'
        add(name + '.' + key, m, scope, 'member')
      }
    }
  }
  if (f.role === 'code') {
    for (const stmt of source.statements) {
      if (
        ts.isModuleDeclaration(stmt) &&
        ts.isStringLiteral(stmt.name) &&
        stmt.body &&
        ts.isModuleBlock(stmt.body)
      ) {
        for (const d of stmt.body.statements)
          if (ts.isInterfaceDeclaration(d)) expose(d, 'augmentation', stmt.name.text + ' / ')
      }
      const nodes = ts.isVariableStatement(stmt) ? stmt.declarationList.declarations : [stmt]
      for (const n of nodes) if (visible.has(n)) expose(n, 'entry')
    }
  }
  function candidate(n: ts.Node, name: string, bucket: StorageMatch[]) {
    const [a, b] = range(n),
      hit = coordinates.find(l => l >= a && l <= b)
    if (hit === undefined) return
    const fields: string[] = []
    if (ts.isCallExpression(n) && n.arguments[0] && ts.isObjectLiteralExpression(n.arguments[0])) {
      for (const p of n.arguments[0].properties)
        if (ts.isPropertyAssignment(p)) {
          const key = p.name.getText(source)
          if (['name', 'version', 'key'].includes(key)) fields.push(text(p, source))
          else if (key === 'tables' && ts.isObjectLiteralExpression(p.initializer))
            fields.push('tables: ' + p.initializer.properties.map(q => q.name?.getText(source)).join(', '))
        }
    } else if (ts.isPropertyAssignment(n)) fields.push(text(n, source))
    bucket.push({ name, source: { file, side, line: hit }, fields })
  }
  function visit(n: ts.Node) {
    if (f.role === 'tests' && ts.isCallExpression(n) && n.arguments.length > 1) {
      const title = n.arguments[0]
      if (title && ts.isStringLiteralLike(title) && /^(it|test)(?:\.|\(|$)/.test(n.expression.getText(source)))
        titles.push({ title: title.text, source: { file, side, line: line(title) } })
    }
    if (f.role === 'code') {
      if (ts.isCallExpression(n)) {
        const fn = n.expression.getText(source).split('.').at(-1) ?? ''
        if (['defineDomain', 'defineStorageDomain', 'defineStorageTable'].includes(fn))
          candidate(n, fn, report.persistence.storage)
        if (['defineTool', 'registerTool'].includes(fn)) candidate(n, fn, report.toolSources)
      }
      if (ts.isPropertyAssignment(n) || ts.isPropertySignature(n)) {
        const key = n.name.getText(source).replace(/['"]/g, '')
        if (['stateSchema', 'stateVersion', 'valueSchema'].includes(key))
          candidate(n, key, report.persistence.storage)
        if (['parameters', 'inputSchema', 'outputSchema', 'argsSchema'].includes(key))
          candidate(n, key, report.toolSources)
      }
    }
    ts.forEachChild(n, visit)
  }
  visit(source)
  return { titles, symbols }
}
function minus(a: CaseTitle[], b: CaseTitle[]) {
  const counts = new Map<string, number>()
  for (const r of b) counts.set(r.title, (counts.get(r.title) ?? 0) + 1)
  return a.filter((r) => {
    const n = counts.get(r.title) ?? 0
    if (!n) return true
    counts.set(r.title, n - 1)
    return false
  })
}

/**
 * Index explicit public declarations and test titles using a virtual compiler host.
 * @param report - Report receiving the comparison.
 * @param pair - Original and revised Git blobs.
 * @param oldTree - Original tree index.
 * @param newTree - Revised tree index.
 */
export function analyzeTypes(
  report: Report,
  pair: SourcePair,
  oldTree: ReadonlyMap<string, string>,
  newTree: ReadonlyMap<string, string>,
) {
  const base = programFor(pair.base, oldTree)
  const head = programFor(pair.head, newTree)
  for (const [output, input] of base.generated) {
    if (head.generated.get(output) !== input) report.generatedEntries.push({ output, input, side: 'base' })
  }
  for (const [output, input] of head.generated) report.generatedEntries.push({ output, input, side: 'head' })
  const missing = new Set([...base.missing, ...head.missing])
  if (missing.size)
    report.notices.push({
      scope: 'Public API',
      message: `${missing.size} typed entry paths could not be mapped to source: ${[...missing].join(', ')}`,
    })
  report.files.forEach((f, i) => {
    if (f.binary || !['code', 'tests'].includes(f.role)) return
    function readSide(side: Side) {
      const { program, visible } = side === 'base' ? base : head
      const key = side === 'base' ? f.oldPath : f.path
      const source = program.getSourceFile(key)
      if (!source) return { symbols: new Map<string, Item>(), titles: [] }
      if (program.getSyntacticDiagnostics(source).length)
        report.notices.push({
          scope: f.role === 'tests' ? 'Test titles' : 'Public API',
          file: i,
          message: `Syntax errors in ${side} · results may be incomplete`,
        })
      return analyzeFile(source, side, f, i, visible, report)
    }
    const a = readSide('base'), b = readSide('head')
    report.cases.added.push(...minus(b.titles, a.titles))
    report.cases.removed.push(...minus(a.titles, b.titles))
    for (const key of new Set([...a.symbols.keys(), ...b.symbols.keys()])) {
      const old = a.symbols.get(key),
        next = b.symbols.get(key)
      if (old?.value === next?.value || (!old?.touched && !next?.touched)) continue
      const touched = next?.touched ? next : old
      if (!touched) continue
      const { name, scope, source, form } = touched
      report.declarations.push({
        name,
        scope,
        source,
        form,
        before: old?.value,
        after: next?.value,
        baseLine: old?.touched ? old.source.line : undefined,
        headLine: next?.touched ? next.source.line : undefined,
      })
    }
  })
}
