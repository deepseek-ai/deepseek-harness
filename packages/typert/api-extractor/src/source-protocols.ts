/** Framework meanings of direct source uses. This layer reads the existing checker; it never opens a Program. */
import ts from 'typescript'
import type { SourceAccess, SourceCallSite, SourceFace } from '@deepseek-ai/dsh-typert-generator'
import type { SourceFacts, SourceMark, SourceRange, SourceUse } from './source-evidence.ts'
import { RemoteFacts } from './remote-facts.ts'

type Operation = 'listen' | 'emit' | 'enumerate' | 'remoteListen' | 'inject' | 'construct' | 'provide' | 'assign' | 'get' | 'accessor' | 'mixin'
  | 'register' | 'registerFactory' | 'render'
type Key = Pick<SourceMark, 'key' | 'candidates' | 'reason'>

const EVENTS = { on: 'listen', once: 'listen', emit: 'emit', parallel: 'emit', serial: 'emit', bail: 'emit', waterfall: 'emit' } as const
const REFLECTION = { provide: 'provide', set: 'assign', get: 'get', accessor: 'accessor', mixin: 'mixin' } as const
/** Cordis installs these string-keyed properties on the root Context; other fields such as baseUrl are not services. */
const BUILT_INS = ['events', 'logger']
/** The symbol-named ServiceRegistry and ComponentRegistry hosts on Context. */
const HOST_SYMBOLS = ['services', 'components'] as const

/** Return the built-in host a Context property declaration denotes, if any. */
function builtInHost(field: ts.PropertySignature, propertyName: string): string | undefined {
  if (ts.isComputedPropertyName(field.name)) {
    const expression = field.name.expression
    return ts.isPropertyAccessExpression(expression) && HOST_SYMBOLS.includes(expression.name.text as typeof HOST_SYMBOLS[number])
      ? expression.name.text : undefined
  }
  return BUILT_INS.includes(propertyName) ? propertyName : undefined
}
/** Members of each role's declared type, inherited and augmented members included, whose calls are operations. */
const MEMBERS: Readonly<Record<string, Readonly<Record<string, Operation>>>> = {
  SERVICE: { ...EVENTS, ...REFLECTION, inject: 'inject' },
  EVENT_SERVICE: { ...EVENTS, dispatch: 'enumerate' },
  REGISTRY_SERVICE: { inject: 'inject' },
  REMOTE_CLIENT: { $on: 'remoteListen' },
  SLOT_CORE: { register: 'register' },
  SLOT_REGISTRY: { register: 'register' },
}
/** Callable roles and the rendering functions supplied by the slot props. */
const SIGNATURES: readonly [role: string, operation: Operation, member?: string][] = [
  ['SLOT_REGISTER_FACTORY', 'registerFactory'],
  ['SLOT_RENDER_FACTORY', 'render'],
  ['SLOT_RENDER', 'render'],
  ['SLOT_RENDER', 'render', 'renderSlot'],
  ['SLOT_RENDER', 'render', 'renderSlotChain'],
]
/** Classes whose constructor registers the service key written as its second argument. */
const PROVIDERS = ['SERVICE_PROVIDER', 'REMOTE_SERVICE']

/** Remove the TypeScript wrappers that leave an expression's runtime value unchanged. */
function unwrap(node: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)
    || ts.isSatisfiesExpression(node) || ts.isNonNullExpression(node)) node = node.expression
  return node
}

/** Fields written in an object literal; a spread discards the earlier fields because it may replace them. */
function fields(object: ts.ObjectLiteralExpression): Map<string, ts.Expression> {
  const result = new Map<string, ts.Expression>()
  for (const property of object.properties) {
    if (ts.isSpreadAssignment(property)) result.clear()
    else if (ts.isShorthandPropertyAssignment(property)) result.set(property.name.text, property.name)
    else if (ts.isPropertyAssignment(property) && (ts.isIdentifier(property.name) || ts.isStringLiteralLike(property.name)
      || ts.isNumericLiteral(property.name))) result.set(property.name.text, property.initializer)
  }
  return result
}

/**
 * Match member operations by the called value and standalone callable roles by their signature.
 * Arguments are read at the call site, not inferred from callers.
 */
export class SourceProtocols {
  private readonly members = new Map<string, Operation>()
  private readonly signatures = new Map<ts.Node, Operation>()
  private readonly providers = new Set<ts.Node>()
  private readonly serviceFields = new Map<ts.Node, string>()
  private readonly remote?: RemoteFacts

  /**
   * @param input - the face's checker and identity helpers.
   * @param roles - symbols of the face's API export roles, resolved by the same checker.
   */
  constructor(private readonly input: SourceFace, roles: ReadonlyMap<string, ts.Symbol>) {
    const { checker } = input
    const client = roles.get('REMOTE_CLIENT')
    if (input.face === 'client' && client) {
      const mount = checker.getDeclaredTypeOfSymbol(client).getProperty('$mount')?.valueDeclaration
      const target = mount && input.declarationOf(mount)
      if (target) this.remote = new RemoteFacts(input, roles, target.id)
    }
    const register = (type: ts.Type, members: Readonly<Record<string, Operation>>): void => {
      for (const [member, operation] of Object.entries(members)) {
        for (const node of checker.getPropertyOfType(type, member)?.declarations ?? []) {
          const target = input.declarationOf(node)
          if (target) this.members.set(target.id, operation)
        }
      }
    }
    for (const [role, members] of Object.entries(MEMBERS)) {
      const symbol = roles.get(role)
      if (symbol === undefined) continue
      const type = checker.getDeclaredTypeOfSymbol(symbol)
      if (role === 'SERVICE') for (const property of type.getProperties()) {
        // Context owns these execution properties directly, not as registered services.
        if (property.name === 'fiber' || property.name === 'invocation') continue
        for (const field of property.declarations ?? []) {
          if (!ts.isPropertySignature(field) || !ts.isInterfaceDeclaration(field.parent)) continue
          if (ts.isModuleBlock(field.parent.parent)) this.serviceFields.set(field, property.name)
          else if (ts.isSourceFile(field.parent.parent) && symbol.declarations?.includes(field.parent)) {
            const host = builtInHost(field, property.name)
            if (host === undefined) continue
            this.serviceFields.set(field, host)
            if (host === 'services') register(checker.getTypeOfSymbol(property), REFLECTION)
          }
        }
      }
      register(type, members)
    }
    for (const role of PROVIDERS) {
      const symbol = roles.get(role)
      if (symbol?.valueDeclaration === undefined) continue
      this.providers.add(symbol.valueDeclaration)
      for (const { declaration } of checker.getTypeOfSymbol(symbol).getConstructSignatures()) {
        const target = declaration && input.declarationOf(declaration)
        if (target) this.members.set(target.id, 'construct')
      }
    }
    for (const [role, operation, member] of SIGNATURES) {
      const symbol = roles.get(role)
      if (!symbol) continue
      for (const declaration of input.callDeclarations(checker.getDeclaredTypeOfSymbol(symbol), member)) {
        this.signatures.set(declaration, operation)
      }
    }
  }

  /**
   * Project one resolved site, retaining the original binding even when no protocol applies.
   * @param site - physical call or construction in the completed face.
   * @returns one source use with independent operation, service and mount evidence.
   */
  call(site: SourceCallSite): SourceUse {
    const { node, call, declaration, path } = site
    if (ts.isNewExpression(node)) return call
    const member = call.target === undefined ? undefined : this.members.get(call.target)
    const operation = member ?? (declaration && this.signatures.get(declaration))
    const marks = this.marks(node, operation, path)
    const mount = this.remote?.mount(node, call.target)
    if (!marks.length && !mount) return call
    return { ...call, ...(marks.length ? { marks } : {}), ...(mount ? { mount } : {}) }
  }

  /**
   * Identify namespace keys without treating their names as proof of activation.
   * @returns the Client namespace provider's candidate naming rule, if established.
   */
  remoteNaming(): SourceFacts['remoteNaming'] {
    return this.remote?.naming()
  }

  private marks(call: ts.CallExpression, operation: Operation | undefined, path: readonly SourceAccess[]): SourceMark[] {
    const { range } = this.input
    const expression = unwrap(call.expression)
    if (ts.isIdentifier(expression)) {
      // Only invoking the very callback yielded by dispatch is a delivery, not inspecting the returned array.
      const binding = this.input.checker.getSymbolAtLocation(expression)?.valueDeclaration
      if (binding && ts.isVariableDeclaration(binding) && ts.isIdentifier(binding.name) && ts.isVariableDeclarationList(binding.parent)
        && binding.parent.flags & ts.NodeFlags.Const && ts.isForOfStatement(binding.parent.parent)) {
        const origin = unwrap(binding.parent.parent.expression)
        if (ts.isCallExpression(origin)) {
          const target = this.input.callAt(origin)?.call.target
          if (target && this.members.get(target) === 'enumerate') {
            const key = this.dispatchName(origin)
            return [{ domain: 'event', role: 'manualDispatch', origin: range(origin), ...this.key(key), ...(key ? { namedAt: range(key) } : {}) }]
          }
        }
      }
    }
    const marks = this.operationMarks(call, operation, range)
    if (!this.serviceFields.size) return marks
    // A framework operation also reads the service that exposes its member.
    const key = this.serviceKey(path)
    if (key) {
      const optional = call.questionDotToken || path.some(access => access.optional)
      marks.push({ domain: 'service', role: 'read', key, ...(optional ? { optional: true } : {}) })
    }
    return marks
  }

  private serviceKey(path: readonly SourceAccess[]): string | undefined {
    let key: string | undefined
    for (const { properties } of path) {
      // An open method key does not undo a definite service read. A choice of services is different.
      if (properties.length !== 1) {
        if (properties.some(property => property.declarations?.some(field => this.serviceFields.has(field)))) return undefined
        continue
      }
      const fields = properties[0]?.declarations
      const candidate = fields?.[0] && this.serviceFields.get(fields[0])
      if (candidate && fields.every(field => this.serviceFields.get(field) === candidate)) key = candidate
    }
    return key
  }

  private operationMarks(call: ts.CallExpression, operation: Operation | undefined, range: (node: ts.Node) => SourceRange): SourceMark[] {
    const [first, second] = call.arguments
    switch (operation) {
      case undefined: return []
      case 'enumerate': return [{ domain: 'event', role: 'enumerate', ...this.key(this.dispatchName(call)) }]
      case 'listen': case 'emit': return [{ domain: 'event', role: operation, ...this.key(this.eventName(first, second)) }]
      case 'remoteListen': return [{ domain: 'event', role: 'listen', otherFace: 'host', ...this.key(first) }]
      case 'inject': return this.inject(first)
      case 'construct': return [{ domain: 'service', role: 'provide', ...this.key(second) }]
      case 'get': return [{ domain: 'service', role: 'get', ...this.key(first), optional: true }]
      case 'provide': case 'assign': case 'accessor': return [{ domain: 'service', role: operation, ...this.key(first) }]
      case 'mixin': {
        const list = second === undefined ? undefined : unwrap(second)
        let exposed: readonly ts.Expression[] | undefined
        if (list !== undefined && ts.isArrayLiteralExpression(list)) exposed = list.elements
        if (list !== undefined && ts.isObjectLiteralExpression(list)) exposed = [...fields(list).values()]
        const exposes = exposed?.flatMap(entry => this.key(entry).key ?? [])
        return [{ domain: 'service', role: 'mixin', ...this.key(first), ...(exposes === undefined ? {} : { exposes }) }]
      }
      case 'render': return [{ domain: 'slot', role: 'render', ...this.key(first) }]
      case 'register': case 'registerFactory': return this.register(operation, first, range)
    }
  }

  /**
   * Recognize the written requirements of a module plugin or of a class that directly extends a service provider role.
   * @param node - one declaration in a file of the selected face.
   * @returns the requirements and their declaring module, when identified.
   */
  declaration(node: ts.VariableDeclaration | ts.PropertyDeclaration): { marks: SourceMark[]; container?: string } | undefined {
    if (!ts.isIdentifier(node.name) || node.name.text !== 'inject') return undefined
    const { checker } = this.input
    if (ts.isPropertyDeclaration(node)) {
      const base = node.parent.heritageClauses?.find(clause => clause.token === ts.SyntaxKind.ExtendsKeyword)?.types[0]
      const owner = base === undefined ? undefined : checker.getTypeAtLocation(base).getSymbol()?.valueDeclaration
      const isStatic = node.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.StaticKeyword) === true
      return isStatic && owner !== undefined && this.providers.has(owner) ? { marks: this.inject(node.initializer) } : undefined
    }
    const statement = node.parent.parent
    const file = node.getSourceFile()
    if (!ts.isVariableStatement(statement) || statement.parent !== file
      || statement.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword) !== true) return undefined
    const module = checker.getSymbolAtLocation(file)
    const apply = module === undefined ? undefined : checker.getExportsOfModule(module).find(symbol => symbol.name === 'apply')
    if (apply === undefined) return undefined
    // A re-export or a function-valued const need not have an entry in this face's declarations.
    const local = apply.valueDeclaration
    const container = local && ts.isFunctionDeclaration(local) && local.getSourceFile() === file
      ? this.input.declarationOf(local)?.id : undefined
    return { marks: this.inject(node.initializer), ...(container === undefined ? {} : { container }) }
  }

  private dispatchName(call: ts.CallExpression): ts.Expression | undefined {
    const args = call.arguments[1] && unwrap(call.arguments[1])
    return args && ts.isArrayLiteralExpression(args) ? this.eventName(args.elements[0], args.elements[1]) : undefined
  }

  /** The event name: the first argument, or the second after an object `this` argument. */
  private eventName(first: ts.Expression | undefined, second: ts.Expression | undefined): ts.Expression | undefined {
    if (first === undefined || ts.isSpreadElement(first)) return first
    const { checker } = this.input
    const type = checker.getTypeAtLocation(first)
    const value = checker.getBaseConstraintOfType(type) ?? type
    return value.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection | ts.TypeFlags.NonPrimitive) ? second : first
  }

  private key(expression: ts.Expression | undefined): Key {
    if (expression === undefined || ts.isSpreadElement(expression)) return { reason: 'unresolved' }
    const type = this.input.checker.getTypeAtLocation(unwrap(expression))
    if (type.isStringLiteral()) return { key: type.value }
    if (type.isUnion() && type.types.every(part => part.isStringLiteral())) {
      return { candidates: [...new Set(type.types.map(part => part.value))].sort(), reason: 'multiple' }
    }
    return { reason: 'unresolved' }
  }

  private inject(expression: ts.Expression | undefined): SourceMark[] {
    const list = expression === undefined ? undefined : unwrap(expression)
    if (list !== undefined && ts.isArrayLiteralExpression(list)) {
      return list.elements.map(element => ({ domain: 'service', role: 'inject', ...this.key(element) }))
    }
    if (list !== undefined && ts.isObjectLiteralExpression(list)) {
      return [...fields(list).keys()].map(key => ({ domain: 'service', role: 'inject', key }))
    }
    return [{ domain: 'service', role: 'inject', reason: 'unresolved' }]
  }

  private register(role: 'register' | 'registerFactory', options: ts.Expression | undefined, range: (node: ts.Node) => SourceRange): SourceMark[] {
    const object = options === undefined ? undefined : unwrap(options)
    const written = object !== undefined && ts.isObjectLiteralExpression(object) ? fields(object) : undefined
    const marks: SourceMark[] = [{ domain: 'slot', role, ...this.key(written?.get('name')) }]
    const children = written?.get('children')
    if (children === undefined) return marks
    const declared = unwrap(children)
    if (!ts.isObjectLiteralExpression(declared)) return [...marks, { domain: 'slot', role: 'child', reason: 'unresolved' }]
    for (const [key, value] of fields(declared)) marks.push({ domain: 'slot', role: 'child', key, origin: range(value) })
    return marks
  }
}
