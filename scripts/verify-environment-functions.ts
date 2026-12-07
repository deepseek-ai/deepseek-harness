/** Check that production EnvironmentRegistry definitions can run from their function source alone. */
import { relative, resolve } from 'node:path'
import { runInNewContext, Script } from 'node:vm'
import ts from 'typescript'
import { faceConfigs } from './ts-project.ts'

const ownerPath = 'packages/experimental/environment/src/index.ts'
const workerPath = 'packages/experimental/environment/src/worker-loop.ts'
const root = resolve(import.meta.dirname, '..')

type RemoteFunction = ts.ArrowFunction | ts.FunctionExpression | (ts.FunctionDeclaration & { body: ts.Block })

function unwrap(expression: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(expression) || ts.isAsExpression(expression) || ts.isSatisfiesExpression(expression)
    || ts.isTypeAssertionExpression(expression) || ts.isNonNullExpression(expression)) expression = expression.expression
  return expression
}

function sourceSymbol(checker: ts.TypeChecker, node: ts.Node): ts.Symbol | undefined {
  const symbol = checker.getSymbolAtLocation(node)
  return symbol !== undefined && (symbol.flags & ts.SymbolFlags.Alias) !== 0 ? checker.getAliasedSymbol(symbol) : symbol
}

function constInitializer(symbol: ts.Symbol | undefined): ts.Expression | undefined {
  const declaration = symbol?.valueDeclaration
  if (declaration === undefined || !ts.isVariableDeclaration(declaration) || !ts.isVariableDeclarationList(declaration.parent)
    || (declaration.parent.flags & ts.NodeFlags.Const) === 0) return undefined
  return declaration.initializer
}

function functionSource(checker: ts.TypeChecker, expression: ts.Expression): RemoteFunction | undefined {
  const seen = new Set<ts.Node>()
  for (let value = unwrap(expression); !seen.has(value);) {
    seen.add(value)
    if (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) return value
    const symbol = sourceSymbol(checker, value)
    const implementation = symbol?.declarations?.find((node): node is RemoteFunction =>
      ts.isFunctionDeclaration(node) && node.body !== undefined)
    if (implementation !== undefined) return implementation
    const initializer = constInitializer(symbol)
    if (initializer === undefined) return undefined
    value = unwrap(initializer)
  }
  return undefined
}

function workerGlobals(source: ts.SourceFile): string[] {
  const contexts: ts.ObjectLiteralExpression[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
      && node.expression.expression.getText(source) === 'vm' && node.expression.name.text === 'createContext') {
      const [globals] = node.arguments
      if (globals === undefined || !ts.isObjectLiteralExpression(globals)) throw new Error(`${workerPath}: expected a literal VM context`)
      contexts.push(globals)
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  const [context] = contexts
  if (contexts.length !== 1 || context === undefined) throw new Error(`${workerPath}: expected exactly one VM context`)
  const intrinsics = runInNewContext('globalThis') as object
  return [...Object.getOwnPropertyNames(intrinsics), ...context.properties.map((property) => {
    const name = property.name
    if (name === undefined || !ts.isIdentifier(name)) throw new Error(`${workerPath}: expected a named VM global`)
    return name.text
  })]
}

// Missing values, including suggestions for Node or browser libraries and missing shorthand values.
const missingValue = new Set([2304, 2552, 2580, 2584, 2591, 2662, 2663, 18004])

function hostBindings(fn: RemoteFunction, checker: ts.TypeChecker, globals: ReadonlySet<string>): string[] {
  const captures = new Set<string>()
  const visit = (node: ts.Node, hasReceiver: boolean): void => {
    if (ts.isPartOfTypeNode(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) return
    if (node.kind === ts.SyntaxKind.ThisKeyword && !hasReceiver) captures.add('this')
    if (ts.isIdentifier(node) && globals.has(node.text)) {
      const parent = node.parent
      const propertyName = (ts.isPropertyAccessExpression(parent) && parent.name === node)
        || (ts.isBindingElement(parent) && parent.propertyName === node)
      if (!propertyName) {
        const symbol = ts.isShorthandPropertyAssignment(parent) && parent.name === node
          ? checker.getShorthandAssignmentValueSymbol(parent)
          : checker.getSymbolAtLocation(node)
        const declarations = symbol?.declarations?.filter(declaration => !declaration.getSourceFile().isDeclarationFile) ?? []
        if (declarations.length > 0 && declarations.every(declaration =>
          declaration.getSourceFile() !== fn.getSourceFile() || declaration.pos < fn.pos || declaration.end > fn.end)) {
          captures.add(node.text)
        }
      }
    }
    const ownReceiver = ts.isFunctionLike(node) && !ts.isArrowFunction(node)
    ts.forEachChild(node, (child) => {
      visit(child, hasReceiver || ts.isClassStaticBlockDeclaration(node)
        || (ownReceiver && (ts.isBlock(child) || ts.isParameter(child)))
        || (ts.isPropertyDeclaration(node) && node.initializer === child))
    })
  }
  visit(fn, false)
  return [...captures].map(name => `'${name}' captures a host binding instead of using the worker's scope`)
}

function isolatedProblems(fn: RemoteFunction, globals: ReadonlySet<string>): string[] {
  const expression = ts.isFunctionDeclaration(fn)
    ? ts.factory.createFunctionExpression(fn.modifiers?.filter(modifier => modifier.kind === ts.SyntaxKind.AsyncKeyword),
      fn.asteriskToken, fn.name, fn.typeParameters, fn.parameters, fn.type, fn.body)
    : fn
  const text = ts.createPrinter().printNode(ts.EmitHint.Expression, expression, fn.getSourceFile())
  const emitted = ts.transpileModule(`(${text}\n)`, {
    compilerOptions: { target: ts.ScriptTarget.ES2024, removeComments: true, noEmitHelpers: true },
    fileName: fn.getSourceFile().languageVariant === ts.LanguageVariant.JSX ? 'definition.tsx' : 'definition.ts',
  }).outputText
  try {
    // Compile, but never evaluate a definition or import any consumer code.
    new Script(emitted)
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    return [`the function source cannot be compiled by the worker: ${error.message}`]
  }
  // Bind the emitted JavaScript without the compiler's CommonJS globals for .js files.
  const source = ts.createSourceFile('environment-run.ts', emitted, ts.ScriptTarget.Latest, true)
  const problems: string[] = []
  const identifiers = new Map<number, string>()
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) identifiers.set(node.getStart(source), node.text)
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      problems.push('dynamic import is not available in the worker')
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  const ambient = ts.createSourceFile('environment-globals.d.ts', [...globals]
    .filter(name => name !== 'globalThis' && name !== 'undefined')
    .map(name => `declare var ${name}: unknown;`).join('\n'), ts.ScriptTarget.Latest)
  const options: ts.CompilerOptions = { noLib: true, types: [], strict: true, target: ts.ScriptTarget.ES2024 }
  const host: ts.CompilerHost = {
    ...ts.createCompilerHost(options),
    getSourceFile: file => [source, ambient].find(input => input.fileName === file),
  }
  const program = ts.createProgram([source.fileName, ambient.fileName], options, host)
  for (const diagnostic of program.getSemanticDiagnostics(source)) {
    if (diagnostic.start === undefined || diagnostic.length === undefined) continue
    const name = identifiers.get(diagnostic.start)
    if (name !== undefined && missingValue.has(diagnostic.code)) problems.push(`'${name}' is not in the function or its worker globals`)
    if (diagnostic.code !== 2339 && diagnostic.code !== 7017 && diagnostic.code !== 7053) continue
    const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ')
    if (message.includes("'typeof globalThis'") && (diagnostic.code !== 7053 || message.includes('does not exist'))) {
      const access = emitted.slice(diagnostic.start, diagnostic.start + diagnostic.length)
      problems.push(`${access} does not name a declared worker global`)
    }
  }
  return [...new Set(problems)]
}

/** The findings from checking the registry's typed production callers. */
export interface EnvironmentFunctionCheck {
  readonly definitions: number
  readonly problems: readonly string[]
}

/**
 * Resolve actual registry calls and check the runtime names in each serializable function.
 * @param program - source program containing the registry and its callers.
 * @param repoRoot - checkout used to resolve the registry and report source locations.
 * @returns the call count and actionable diagnostics; zero calls indicates a wrong corpus.
 */
export function checkEnvironmentFunctions(program: ts.Program, repoRoot: string): EnvironmentFunctionCheck {
  const owner = program.getSourceFile(resolve(repoRoot, ownerPath))
  const worker = program.getSourceFile(resolve(repoRoot, workerPath))
  const registry = owner?.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'EnvironmentRegistry')
  const define = registry !== undefined && ts.isClassDeclaration(registry)
    ? registry.members.find(member => ts.isMethodDeclaration(member) && ts.isIdentifier(member.name) && member.name.text === 'define')
    : undefined
  if (define === undefined || worker === undefined) throw new Error(`Registry or worker source not found: ${ownerPath}, ${workerPath}`)
  const globals = new Set(workerGlobals(worker))
  const checker = program.getTypeChecker()
  const problems: string[] = []
  const checked = new Set<RemoteFunction>()
  const presentType = (node: ts.Node): ts.Type => checker.getNonNullableType(checker.getTypeAtLocation(node))
  const isRegistryMethod = (node: ts.Node): boolean =>
    presentType(node).getCallSignatures().some(signature => signature.declaration === define)
  const isDefineAccess = (node: ts.Node): node is ts.PropertyAccessExpression | ts.ElementAccessExpression => {
    if (ts.isPropertyAccessExpression(node)) return node.name.text === 'define'
    if (!ts.isElementAccessExpression(node)) return false
    const key = checker.getTypeAtLocation(node.argumentExpression)
    return key.isStringLiteral() && key.value === 'define'
  }
  const isRegistryAccess = (node: ts.PropertyAccessExpression | ts.ElementAccessExpression): boolean => {
    if (isRegistryMethod(node)) return true
    const seen = new Set<ts.Expression>()
    for (let receiver = unwrap(node.expression); !seen.has(receiver);) {
      seen.add(receiver)
      if (presentType(receiver).getProperty('define')?.declarations?.includes(define)) return true
      const initializer = constInitializer(sourceSymbol(checker, receiver))
      if (initializer === undefined) return false
      receiver = unwrap(initializer)
    }
    return false
  }
  let definitions = 0
  const location = (node: ts.Node): string => {
    const file = node.getSourceFile()
    const { line, character } = file.getLineAndCharacterOfPosition(node.getStart(file))
    return `${relative(repoRoot, file.fileName).replaceAll('\\', '/')}:${line + 1}:${character + 1}`
  }
  const checkDefinition = (node: ts.CallExpression): void => {
    definitions++
    const [argument] = node.arguments
    const fn = argument === undefined ? undefined : functionSource(checker, argument)
    if (fn === undefined) {
      problems.push(`${location(node)}: pass an inline function or a statically resolvable named function to EnvironmentRegistry.define`)
    } else if (!checked.has(fn)) {
      checked.add(fn)
      for (const finding of [...hostBindings(fn, checker, globals), ...isolatedProblems(fn, globals)]) {
        problems.push(`${location(fn)}: ${finding} (defined at ${location(node)})`)
      }
    }
  }
  const visit = (node: ts.Node): void => {
    if (ts.isPartOfTypeNode(node) || ts.isTypeAliasDeclaration(node) || ts.isInterfaceDeclaration(node)) return
    if (isDefineAccess(node) && isRegistryAccess(node)) {
      let target: ts.Node = node
      while (ts.isExpression(target.parent) && unwrap(target.parent) === node) target = target.parent
      if (ts.isCallExpression(target.parent) && target.parent.expression === target) checkDefinition(target.parent)
      else problems.push(`${location(node)}: call EnvironmentRegistry.define directly so its function can be checked`)
    }
    if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent) && isRegistryMethod(node.name)) {
      problems.push(`${location(node)}: call EnvironmentRegistry.define directly instead of destructuring it`)
    }
    ts.forEachChild(node, visit)
  }
  for (const fileName of program.getRootFileNames()) {
    const source = program.getSourceFile(fileName)
    if (source === undefined) throw new Error(`Environment caller source not loaded: ${fileName}`)
    visit(source)
  }
  return { definitions, problems }
}

function main(): void {
  const host = faceConfigs(root, 'host')
  const candidates = new Set<string>()
  for (const project of host.byPath.values()) {
    for (const file of project.fileNames) {
      const path = relative(root, file).replaceAll('\\', '/')
      if (!/^(?:apps|examples|packages)\//u.test(path)
        || /(?:\/(?:tests|fixtures)\/|\.(?:spec|test|e2e|d)\.[cm]?[jt]sx?$)/u.test(path)) continue
      candidates.add(file)
    }
  }
  const program = ts.createProgram([...candidates], { ...host.root.options, noEmit: true, composite: false })
  const { definitions, problems } = checkEnvironmentFunctions(program, root)
  if (definitions === 0) throw new Error('No EnvironmentRegistry.define calls found; check the caller corpus')
  if (problems.length === 0) {
    console.log(`verify-environment-functions: checked ${definitions} environment definitions.`)
    return
  }
  console.error(`verify-environment-functions: pass host values as run arguments or use env.origin handlers.\n${problems.join('\n')}`)
  process.exitCode = 1
}

if (import.meta.main) main()
