/** Compare named TypeScript declarations against package entry points without loading plugins. */
import ts from 'typescript'
import { posix } from 'node:path'
import { changedLines } from './git.ts'
import { difference, object, record } from './json.ts'
import { sourceFile as tsPath, sourceRole } from './paths.ts'
import type { CaseTitle, Declaration, Patch, Ref, Report, Side, SourcePair, StorageMatch } from './types.ts'

const print = ts.createPrinter({ removeComments: true })
function text(node: ts.Node, source: ts.SourceFile) {
  return print.printNode(ts.EmitHint.Unspecified, node, source).trim().replace(/;$/, '')
}
function signature(node: ts.Node, source: ts.SourceFile) {
  if (ts.isClassDeclaration(node) || ts.isInterfaceDeclaration(node))
    return source.text.slice(node.getStart(source), node.members.pos).trim().replace(/\{$/, '').trim()
  if (ts.isFunctionLike(node) && 'body' in node && node.body && ts.isBlock(node.body))
    return source.text.slice(node.getStart(source), node.body.getStart(source)).trim()
  if (!ts.isPropertyDeclaration(node) && !ts.isVariableDeclaration(node)) return text(node, source)
  // Keep the whole property prefix, including static, readonly and optionality.
  const prefix = source.text.slice(node.getStart(source), node.name.end)
  const optional = ts.isPropertyDeclaration(node) && node.questionToken
  const name = prefix + (optional ? '?' : '')
  if (node.type) return name + ': ' + text(node.type, source)
  const value = node.initializer
  if (!value) return name
  if (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) {
    const params = value.parameters.map(p => text(p, source)).join(', ')
    const generics = value.typeParameters?.map(param => text(param, source)).join(', ')
    const types = generics ? `<${generics}>` : ''
    const result = value.type ? text(value.type, source) : '…'
    return `${name}: ${types}(${params}) => ${result}`
  }
  if (ts.isLiteralExpression(value) || value.kind === ts.SyntaxKind.TrueKeyword ||
    value.kind === ts.SyntaxKind.FalseKeyword || value.kind === ts.SyntaxKind.NullKeyword ||
    (ts.isPrefixUnaryExpression(value) && ts.isNumericLiteral(value.operand))) return text(node, source)
  return name
}

interface Entry {
  file: string
  specifier: string
  target: string
  path: string
}

function exportedPaths(files: Map<string, string>, tree: ReadonlyMap<string, string>) {
  const entries: Entry[] = []
  const invalid: string[] = []
  const generated = new Map<string, string>()
  const missing: string[] = []
  for (const [file, body] of files) {
    if (!file.endsWith('/package.json')) continue
    let pkg: Record<string, unknown>
    try {
      pkg = object(JSON.parse(body))
    } catch (error) {
      if (!(error instanceof Error)) throw error
      invalid.push(file + ' · ' + error.message)
      continue
    }
    const dir = posix.dirname(file)
    const candidates = new Map<string, unknown>()
    if (pkg.types) candidates.set('.', pkg.types)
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
          } else if (value.types) candidates.set(key, value.types)
        } else if (typeof value === 'string' && tsPath.test(value)) candidates.set(key, value)
      }
    }
    let input: string | undefined
    for (const [specifier, item] of candidates) {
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
      if (files.has(target)) entries.push({ file, specifier, target: item, path: target })
    }
    for (const output of outputs) {
      if (input) generated.set(output, input)
      else missing.push(output)
    }
  }
  return { entries, missing, generated, invalid }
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
        const jsx = resolvedFileName?.endsWith('.tsx')
        const extension = jsx ? ts.Extension.Tsx : ts.Extension.Ts
        return { resolvedModule: resolvedFileName ? { resolvedFileName, extension } : undefined }
      })
    },
  }
  const { entries, missing, generated, invalid } = exportedPaths(files, tree)
  const program = ts.createProgram([...paths], options, host)
  const checker = program.getTypeChecker(),
    visible = new Set<ts.Node>()
  const exportsByEntry = new Map<string, Exposure>()
  for (const entry of entries) {
    const source = program.getSourceFile(entry.path)
    const symbol = source && checker.getSymbolAtLocation(source)
    if (!symbol) continue
    for (const ex of checker.getExportsOfModule(symbol)) {
      const target = ex.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(ex) : ex
      for (const d of target.declarations ?? []) visible.add(d)
      const name = ex.name
      const site = ex.declarations?.find(ts.isExportSpecifier)
      const origin = target.declarations?.[0]?.getSourceFile().fileName ?? entry.path
      let via: ts.ExportDeclaration | undefined
      if (site && ts.isNamedExports(site.parent)) via = site.parent.parent
      else if (origin !== entry.path) {
        via = source.statements.filter(ts.isExportDeclaration).find((stmt) => {
          if (stmt.exportClause || !stmt.moduleSpecifier) return false
          const mod = checker.getSymbolAtLocation(stmt.moduleSpecifier)
          return mod && checker.getExportsOfModule(mod).some(x => x.name === name)
        })
      }
      const key = JSON.stringify([entry.file, entry.specifier, name])
      exportsByEntry.set(key, { entry, name, origin, via, site })
    }
  }
  const targets = new Map(entries.map(e => [JSON.stringify([e.file, e.specifier]), e.target]))
  return { program, checker, visible, missing, generated, invalid, exportsByEntry, targets }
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
  checker: ts.TypeChecker,
) {
  const toolSources: StorageMatch[] = []
  const storage: StorageMatch[] = []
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
  function add(name: string, node: ts.Node, scope: Item['scope'], form: Declaration['form'], value = signature(node, source)) {
    const [start, end] = range(node)
    const hit = coordinates.find(n => n >= start && n <= end)
    let key = scope + ' ' + name,
      i = 1
    while (symbols.has(key)) key = scope + ' ' + name + '#' + String(++i)
    symbols.set(key, {
      name,
      value,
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
  if (sourceRole(f.role)) {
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
      if (!ts.isVariableStatement(stmt)) {
        if (visible.has(stmt)) expose(stmt, 'entry')
        continue
      }
      for (const decl of stmt.declarationList.declarations) {
        if (ts.isIdentifier(decl.name)) {
          if (visible.has(decl)) expose(decl, 'entry')
        } else {
          const bindings = (pattern: ts.BindingPattern) => {
            for (const element of pattern.elements) {
              if (ts.isOmittedExpression(element)) continue
              if (!ts.isIdentifier(element.name)) bindings(element.name)
              else if (visible.has(element)) {
                const name = element.name.text
                const type = checker.typeToString(checker.getTypeAtLocation(element), element, ts.TypeFormatFlags.NoTruncation)
                add(name, decl, 'entry', 'binding', name + ': ' + type)
              }
            }
          }
          bindings(decl.name)
        }
      }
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
    if (sourceRole(f.role)) {
      if (ts.isCallExpression(n)) {
        const fn = n.expression.getText(source).split('.').at(-1) ?? ''
        if (['defineDomain', 'defineStorageDomain', 'defineStorageTable'].includes(fn))
          candidate(n, fn, storage)
        if (['defineTool', 'registerTool'].includes(fn)) candidate(n, fn, toolSources)
      }
      if (ts.isPropertyAssignment(n) || ts.isPropertySignature(n)) {
        const key = n.name.getText(source).replace(/['"]/g, '')
        if (['stateSchema', 'stateVersion', 'valueSchema'].includes(key))
          candidate(n, key, storage)
        if (['parameters', 'inputSchema', 'outputSchema', 'argsSchema'].includes(key))
          candidate(n, key, toolSources)
      }
    }
    ts.forEachChild(n, visit)
  }
  visit(source)
  return { titles, symbols, toolSources, storage }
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
 * @returns Tool and persistence candidates collected during the same syntax walk.
 */
export function analyzeTypes(
  report: Report,
  pair: SourcePair,
  oldTree: ReadonlyMap<string, string>,
  newTree: ReadonlyMap<string, string>,
) {
  const toolSources: StorageMatch[] = []
  const storage: StorageMatch[] = []
  const base = programFor(pair.base, oldTree)
  const head = programFor(pair.head, newTree)
  for (const [output, input] of base.generated) {
    if (head.generated.get(output) !== input) report.generatedEntries.push({ output, input, side: 'base' })
  }
  for (const [output, input] of head.generated) report.generatedEntries.push({ output, input, side: 'head' })
  for (const invalid of new Set([...base.invalid, ...head.invalid]))
    report.notices.push({ scope: 'api', message: 'Invalid API manifest · ' + invalid })
  const missing = new Set([...base.missing, ...head.missing])
  if (missing.size)
    report.notices.push({
      scope: 'api',
      message: `${missing.size} typed entry paths could not be mapped to source: ${[...missing].join(', ')}`,
    })
  report.files.forEach((f, i) => {
    if (f.binary || (!sourceRole(f.role) && f.role !== 'tests')) return
    function readSide(side: Side) {
      const { program, visible, checker } = side === 'base' ? base : head
      const key = side === 'base' ? f.oldPath : f.path
      const source = program.getSourceFile(key)
      if (!source) return { symbols: new Map<string, Item>(), titles: [] }
      if (program.getSyntacticDiagnostics(source).length)
        report.notices.push({
          scope: f.role === 'tests' ? 'titles' : 'api',
          file: i,
          message: `Syntax errors in ${side} · results may be incomplete`,
        })
      const result = analyzeFile(source, side, f, i, visible, checker)
      toolSources.push(...result.toolSources)
      storage.push(...result.storage)
      return result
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
        ...difference(old?.value, next?.value),
        baseLine: old?.touched ? old.source.line : undefined,
        headLine: next?.touched ? next.source.line : undefined,
      })
    }
  })
  compareExports(report, base, head)
  return { toolSources, storage }
}

interface Exposure {
  entry: Entry
  name: string
  origin: string
  via: ts.ExportDeclaration | undefined
  site: ts.ExportSpecifier | undefined
}

function exportText(value: Exposure, manifestChange: boolean) {
  const { site, via, entry, name } = value
  if (manifestChange) return name + ' · ' + entry.specifier + ' → ' + entry.target
  const specifier = site ? text(site, site.getSourceFile()) : name
  const type = via?.isTypeOnly ? 'type ' : ''
  const from = via?.moduleSpecifier
  const suffix = from ? ' from ' + text(from, from.getSourceFile()) : ''
  return 'export ' + type + '{ ' + specifier + ' }' + suffix
}

function exportRef(files: Patch[], exposure: Exposure, side: Side, manifestChange: boolean): Ref | undefined {
  const { entry, site, via } = exposure
  const node = site ?? via
  const source = node?.getSourceFile()
  let path = source?.fileName
  if (manifestChange) path = entry.file
  if (!path) return
  const file = files.findIndex(f => (side === 'base' ? f.oldPath : f.path) === path)
  const patch = files[file]
  if (!patch) return
  const edited = patch.hunks.flatMap(h => [...changedLines(h)]).filter(l => l.side === side)
  let line
  if (manifestChange) {
    line = edited.find(l => l.text.includes(JSON.stringify(entry.target))) ??
      edited.find(l => l.text.includes(JSON.stringify(entry.specifier))) ?? edited[0]
  } else if (source && node) {
    const first = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1
    const last = source.getLineAndCharacterOfPosition(node.getEnd() - 1).line + 1
    line = edited.find(l => first <= l.line && l.line <= last)
    if (!line && via) {
      const end = source.getLineAndCharacterOfPosition(via.getEnd() - 1).line + 1
      line = edited.find(l => l.line === end)
    }
  }
  if (line) return { file, side, line: line.line }
}

function compareExports(report: Report, previous: ReturnType<typeof programFor>, current: ReturnType<typeof programFor>) {
  const base = previous.exportsByEntry
  const head = current.exportsByEntry
  const seen = new Set<string>()
  for (const key of new Set([...base.keys(), ...head.keys()])) {
    const a = base.get(key)
    const b = head.get(key)
    const entry = b ?? a
    if (!entry) continue
    const targetKey = JSON.stringify([entry.entry.file, entry.entry.specifier])
    const switched = previous.targets.get(targetKey) !== current.targets.get(targetKey)
    const manifestChange = switched && report.files.some(f => f.path === entry.entry.file && f.status === 'M')
    if (!manifestChange && !a?.via && !b?.via) continue
    const before = a && exportText(a, manifestChange)
    const after = b && exportText(b, manifestChange)
    if (before === after) continue
    // An alias edit can add a name in a package whose manifest also has an unrelated change.
    const locate = (row: Exposure, side: Side) => {
      const source = exportRef(report.files, row, side, false)
      if (source || !manifestChange) return source
      return exportRef(report.files, row, side, true)
    }
    const left = a && locate(a, 'base')
    const right = b && locate(b, 'head')
    const source = right ?? left
    if (!source) continue
    const id = JSON.stringify([source, before, after])
    if (seen.has(id)) continue
    seen.add(id)
    report.declarations.push({
      name: entry.name, ...difference(before, after), scope: 'entry', form: 'statement', source,
      baseLine: left?.line, headLine: right?.line,
    })
  }
}
