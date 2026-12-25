/** Static Client mounts and the Context key remapping that names namespace candidates. */
import ts from 'typescript'
import type { SourceFace } from '@deepseek-ai/dsh-typert-generator'
import type { MountContribution, SourceFacts, SourceUse } from './source-evidence.ts'

/** A second mapping over the namespace map makes the service key ambiguous, even if only one uses a prefix. */
function namespaceMapping(checker: ts.TypeChecker, context: ts.Symbol, namespaces: ts.Symbol) {
  let mapping: ts.MappedTypeNode | undefined
  for (const base of checker.getDeclaredTypeOfSymbol(context).getBaseTypes() ?? []) {
    for (const node of base.getSymbol()?.declarations ?? []) {
      if (!ts.isMappedTypeNode(node)) continue
      const { constraint } = node.typeParameter
      if (!constraint || !ts.isTypeOperatorNode(constraint) || constraint.operator !== ts.SyntaxKind.KeyOfKeyword
        || checker.getTypeFromTypeNode(constraint.type).getSymbol() !== namespaces) continue
      if (mapping && mapping !== node) return
      mapping = node
    }
  }
  return mapping
}

/** Owned by one Client scan. All identities belong to its checker. */
export class RemoteFacts {
  private readonly defaults = new Map<ts.Symbol, string>()
  private readonly forwarded = new Map<ts.ParameterDeclaration, MountContribution[]>()

  /**
   * @param input - borrowed Client compiler face.
   * @param roles - resolved declarations of the selected API entry.
   * @param mountTarget - declaration id of the marked Client Remote mount method.
   */
  constructor(private readonly input: SourceFace, private readonly roles: ReadonlyMap<string, ts.Symbol>,
    private readonly mountTarget: string) {
    const { checker } = input
    const generated = new Set<ts.SourceFile>()
    for (const role of ['REMOTE_NAMESPACES', 'REMOTE_ENDPOINTS', 'REMOTE_SCOPES']) {
      for (const node of roles.get(role)?.declarations ?? []) {
        if (node.getSourceFile().isDeclarationFile) generated.add(node.getSourceFile())
      }
    }
    for (const file of generated) {
      const module = checker.getSymbolAtLocation(file)
      const value = module && checker.getExportsOfModule(module).find(s => s.name === 'default')
      if (value) this.defaults.set(input.resolveSymbol(value), input.location(file).file)
    }
    // One-hop contribution forwarding is supported only for direct calls to function declarations.
    for (const site of input.sites) {
      if (!('call' in site)) continue
      const { node, declaration } = site
      if (!declaration || !ts.isFunctionDeclaration(declaration)) continue
      if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression)) continue
      const callee = checker.getSymbolAtLocation(node.expression)
      if (!callee || input.resolveSymbol(callee).valueDeclaration !== declaration) continue
      for (const [i, argument] of node.arguments.entries()) {
        if (ts.isSpreadElement(argument)) break
        const file = this.file(argument), param = declaration.parameters[i]
        if (!file || !param || param.dotDotDotToken) continue
        const list = this.forwarded.get(param) ?? []
        list.push({ file, at: input.location(argument) })
        this.forwarded.set(param, list)
      }
    }
  }

  private file(node: ts.Expression): string | undefined {
    const symbol = ts.isIdentifier(node) && this.input.checker.getSymbolAtLocation(node)
    return symbol ? this.defaults.get(this.input.resolveSymbol(symbol)) : undefined
  }

  /**
   * Resolve a marked mount to the written inputs that reach it without a runtime lookup.
   * @param call - observed Client call.
   * @param target - bound callee id, absent for a call with no definite value target.
   * @returns evidence per written input, retaining an unresolved location without inventing a file.
   */
  mount(call: ts.CallExpression, target: string | undefined): SourceUse['mount'] {
    const arg = call.arguments[0]
    if (!arg || target !== this.mountTarget) return
    const { checker } = this.input
    const record = (node: ts.Expression): MountContribution => {
      const file = this.file(node)
      return { at: this.input.location(node), ...(file ? { file } : {}) }
    }
    const local = checker.getSymbolAtLocation(arg)?.valueDeclaration
    if (local && ts.isVariableDeclaration(local) && ts.isVariableDeclarationList(local.parent) && local.parent.flags & ts.NodeFlags.Const) {
      const loop = local.parent.parent
      if (ts.isForOfStatement(loop) && ts.isArrayLiteralExpression(loop.expression)) return loop.expression.elements.map(record)
    }
    if (local && ts.isParameter(local) && this.forwarded.has(local)) {
      // A reassigned parameter, or one also used elsewhere, is not a transparent forwarding site.
      const refs = this.input.valueReferences(local, local.parent)
      if (refs.length === 1 && refs[0] === arg) return this.forwarded.get(local)
    }
    return [record(arg)]
  }

  /**
   * Read the marked Context's direct mapping from each namespace K to a prefixed key of type Namespaces[K].
   * @returns the unique candidate key template, not a claim that a provider is active.
   */
  naming(): SourceFacts['remoteNaming'] {
    const context = this.roles.get('SERVICE'), namespaces = this.roles.get('REMOTE_NAMESPACES')
    if (!context || !namespaces) return
    const { checker } = this.input
    const mapping = namespaceMapping(checker, context, namespaces)
    if (!mapping) return
    const { nameType, type, typeParameter } = mapping
    const key = checker.getTypeAtLocation(typeParameter.name)
    if (!type || !ts.isIndexedAccessTypeNode(type) || checker.getTypeFromTypeNode(type.objectType).getSymbol() !== namespaces
      || checker.getTypeFromTypeNode(type.indexType) !== key) return
    if (!nameType || !ts.isTemplateLiteralTypeNode(nameType) || nameType.templateSpans.length !== 1) return
    const span = nameType.templateSpans[0]
    if (!span || span.literal.text) return
    const variable = checker.getTypeFromTypeNode(span.type)
    const stringKey = variable.isIntersection() && variable.types.length === 2
      && variable.types.includes(key) && variable.types.includes(checker.getStringType())
    if (variable !== key && !stringKey) return
    return { rule: { basis: 'mapped', prefix: nameType.head.text, template: nameType.getText().slice(1, -1),
      declaration: this.input.location(nameType) } }
  }
}
