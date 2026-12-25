/** Static member identity, distinct from the declaration that supplies a call signature. */
import ts from 'typescript'
import type { SourceFactsInput } from '../compiler/analyzer.ts'
import { receiverProperty, referencedFunctions, sourceCallee, type SourceAccess } from './access.ts'
import type { SourceDeclarations } from './declarations.ts'
import type { SourceCallBinding, SourceItem } from './model.ts'

type Signature = ts.SignatureDeclaration | ts.JSDocSignature

/** Preserve distinct compiler-resolved declarations as candidates. */
function alternatives(items: readonly (SourceItem | undefined)[]): SourceCallBinding | undefined {
  const ids = new Set(items.flatMap(item => item ? [item.id] : []))
  if (!ids.size) return undefined
  if (ids.size === 1 && items[0] && !items.includes(undefined)) return { target: items[0].id }
  return { candidates: [...ids].sort(), reason: 'multiple' }
}

/** Queries live only during a source reader callback. They never infer a service from a receiver type. */
export class SourceMembers {
  /**
   * @param input - the borrowed compiler face.
   * @param index - declaration identities of this face.
   */
  constructor(private readonly input: SourceFactsInput, private readonly index: SourceDeclarations) {}

  /**
   * Group object properties by source function references in their initializers. No execution is implied.
   * @returns reverse links between declaration ids, without compiler objects.
   */
  functionAliases(): ReadonlyMap<string, readonly string[]> {
    const aliases = new Map<string, string[]>()
    for (const [node, item] of this.index.itemByNode) {
      if (!item?.callable || (!ts.isShorthandPropertyAssignment(node) && !ts.isPropertyAssignment(node))) continue
      for (const value of referencedFunctions(this.input, node)) {
        const target = this.index.itemByNode.get(value)
        if (!target || target.id === item.id) continue
        const properties = aliases.get(target.id) ?? []
        if (!properties.includes(item.id)) properties.push(item.id)
        aliases.set(target.id, properties)
      }
    }
    return aliases
  }

  /**
   * Identify the named type that exposes a property without its own declaration.
   * @param type - instantiated receiver, not the syntax of its type arguments.
   * @returns a named workspace declaration when the type has one.
   */
  private owner(type: ts.Type): SourceItem | undefined {
    const symbol = type.aliasSymbol ?? type.getSymbol()
    if (!symbol) return
    for (const part of this.input.resolveSymbol(symbol).declarations ?? []) {
      const item = this.index.ref(part)
      if (item?.kind === 'type') return item
    }
  }

  private targets(type: ts.Type, property: ts.Symbol): (SourceItem | undefined)[] {
    const parts = this.input.resolveSymbol(property).declarations
    if (parts?.length) return parts.map(part => this.index.ref(part))
    // A remapped key may have no source declaration. Its identity belongs to the exposing type,
    // not the function type shared by its siblings. A compiler-local unique-symbol key is not stable.
    if (String(property.escapedName).startsWith('__@')) return []
    const { checker } = this.input
    const signatures = checker.getNonNullableType(checker.getTypeOfSymbol(property)).getCallSignatures()
    const owner = signatures.length ? this.owner(type) : undefined
    if (!owner) return []
    return signatures.map(({ declaration }) => this.index.mapped(owner, property.name,
      declaration && this.index.signatureOwner(declaration)))
  }

  /**
   * Enumerate only public instance members of the instantiated receiver. The caller chooses which
   * properties to follow. A method's parameters and result are not properties of the receiver.
   * @param type - the actual receiver type.
   * @returns each visible declaration and its type at this receiver.
   */
  private *publicMembers(type: ts.Type): Iterable<{ item: SourceItem; type: ts.Type }> {
    const { checker } = this.input
    for (const property of checker.getPropertiesOfType(type)) {
      const items = this.targets(type, property)
      if (items.some(item => item?.visibility || item?.static)) continue
      for (const item of items) if (item) yield { item, type: checker.getNonNullableType(checker.getTypeOfSymbol(property)) }
    }
  }

  /**
   * Collect an instantiated surface before completing the declaration index. A recursive generic can
   * produce a new type at each step; independent branches can instantiate it differently.
   * @param root - the selected receiver.
   * @param traversal - whether to follow nested public properties and getters.
   * @returns the selected declaration ids, including owners of mapped properties.
   */
  surface(root: ts.Type, traversal: 'direct' | 'nested'): ReadonlySet<string> {
    const targets = new Set<string>(), visited = new Set<ts.Type>(), active = new Set<string>()
    const visit = (type: ts.Type): void => {
      if (visited.has(type) || !(type.flags & (ts.TypeFlags.Object | ts.TypeFlags.Union | ts.TypeFlags.Intersection))) return
      const owner = this.owner(type)
      if (owner && active.has(owner.id)) return
      visited.add(type)
      if (owner) { targets.add(owner.id); active.add(owner.id) }
      for (const member of this.publicMembers(type)) {
        targets.add(member.item.id)
        if (traversal === 'nested' && (member.item.member === 'property' || member.item.member === 'get')) visit(member.type)
      }
      if (owner) active.delete(owner.id)
    }
    visit(root)
    return targets
  }

  /**
   * Resolve the callee's source declaration independently of the signature selected by the checker.
   * @param node - a physical call or construction on this face.
   * @returns the receiver path, an unambiguous signature declaration when available, and a serializable binding.
   */
  resolve(node: ts.CallExpression | ts.NewExpression): {
    path: readonly SourceAccess[]
    declaration: Signature | undefined
    binding: SourceCallBinding
  } {
    const { checker } = this.input
    const { path, value } = sourceCallee(this.input, node.expression)
    const type = checker.getNonNullableType(checker.getTypeAtLocation(node.expression))
    // A synthesized union signature can point to just the first branch.
    const declaration = type.isUnion() ? undefined : checker.getResolvedSignature(node)?.declaration
    const signature = declaration && this.index.signatureOwner(declaration)
    const construct = ts.isNewExpression(node) || node.expression.kind === ts.SyntaxKind.SuperKeyword
    const functions = !path.length && !value && !construct && type.isUnion() ? this.functions(type) : undefined
    const binding = this.bind(value, construct, path.at(-1)) ?? functions ?? {
      reason: declaration && !this.input.packageOf(declaration.getSourceFile().fileName) ? 'external' : 'unresolved',
    }
    const distinct = signature && signature.id !== binding.target && !binding.candidates?.includes(signature.id)
    return {
      path, declaration: binding.candidates ? undefined : declaration,
      binding: distinct ? { ...binding, signatureTarget: signature.id } : binding,
    }
  }

  /** Union parts retain source function identities, unlike synthesized signatures and callback type signatures. */
  private functions(type: ts.UnionType): SourceCallBinding | undefined {
    return alternatives(type.types.flatMap((part) => {
      const symbol = part.getSymbol()
      const value = symbol && this.input.resolveSymbol(symbol).valueDeclaration
      if (value && ts.isFunctionDeclaration(value)) return [this.index.ref(value)]
      return part.getCallSignatures().map(({ declaration }) => {
        if (!declaration || (!ts.isFunctionDeclaration(declaration) && !ts.isFunctionExpression(declaration)
          && !ts.isArrowFunction(declaration))) return undefined
        return this.index.signatureOwner(declaration)
      })
    }))
  }

  private bind(value: ts.Declaration | undefined, construct: boolean, access?: SourceAccess): SourceCallBinding | undefined {
    if (!access) {
      if (!value || ts.isParameter(value)) return
      const item = this.valueTarget(value, construct)
      return item && { target: item.id }
    }
    const { checker } = this.input
    const type = checker.getNonNullableType(checker.getTypeAtLocation(access.receiver))
    const receivers = type.isUnion() ? type.types : [type]
    return alternatives(receivers.flatMap(receiver => access.properties.flatMap((property) => {
      const selected = receivers.length > 1 ? receiverProperty(checker, receiver, property) : property
      if (!selected) return [undefined]
      const part = this.input.resolveSymbol(selected).valueDeclaration
      if (part && (ts.isClassDeclaration(part) || ts.isFunctionDeclaration(part) || ts.isVariableDeclaration(part))) {
        return [this.valueTarget(part, construct)]
      }
      return this.targets(receiver, selected)
    })))
  }

  /**
   * Share one target between instance initialization and construction sites.
   * @param owner - the class whose instance is being initialized.
   * @returns the constructor declaration, or the class itself for an implicit constructor.
   */
  constructionTarget(owner: ts.ClassLikeDeclaration): SourceItem | undefined {
    return this.index.ref(owner.members.find(ts.isConstructorDeclaration) ?? owner)
  }

  private valueTarget(value: ts.Declaration, construct: boolean): SourceItem | undefined {
    if (construct && ts.isClassLike(value)) return this.constructionTarget(value)
    if (ts.isFunctionExpression(value)) return this.index.signatureOwner(value)
    return this.index.ref(value)
  }
}
