/** Declaration identities and source queries scoped to one borrowed TypeScript checker. */
import ts from 'typescript'
import type { SourceFactsInput } from '../compiler/analyzer.ts'
import type { SourceLocation } from '../model/model.ts'
import { isValueWrapper, sourceCallee, sourceFunction, sourceValue } from './access.ts'
import type { SourceItem, SourceRange, SourceTypeUse } from './model.ts'
import { typeOccurrences } from './references.ts'
import { namedType, withTypeLinks } from './signatures.ts'

function memberDeclaration(node: ts.Node): node is ts.MethodDeclaration | ts.MethodSignature | ts.PropertyDeclaration | ts.PropertySignature
  | ts.GetAccessorDeclaration | ts.SetAccessorDeclaration | ts.ConstructorDeclaration
  | ts.ParameterPropertyDeclaration | ts.PropertyAssignment | ts.ShorthandPropertyAssignment {
  return ts.isMethodDeclaration(node) || ts.isMethodSignature(node) || ts.isPropertyDeclaration(node) || ts.isPropertySignature(node)
    || ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node) || ts.isConstructorDeclaration(node)
    || ts.isParameterPropertyDeclaration(node, node.parent) || ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)
}

/** TypeScript also represents destructuring assignment targets as object literals. */
function assignmentTarget(node: ts.Node): boolean {
  while (ts.isObjectLiteralExpression(node.parent) || ts.isPropertyAssignment(node.parent)
    || ts.isArrayLiteralExpression(node.parent) || ts.isSpreadElement(node.parent)) node = node.parent
  const { parent } = node
  if (ts.isBinaryExpression(parent)) return parent.left === node && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
  return (ts.isForOfStatement(parent) || ts.isForInStatement(parent)) && parent.initializer === node
}

/** Register nodes while visiting sources. Finish and discard the index before returning its borrowed compiler face. */
export class SourceDeclarations {
  // Constructors share their class node; mapped properties without a declaration use their qualified id.
  private readonly declarations = new Map<ts.Symbol | ts.Node | string, SourceItem>()
  private readonly nodes = new Map<ts.Node, SourceItem | undefined>()
  private readonly memberNames = new Map<string, Map<string, string>>()
  private readonly ids = new Map<ts.Symbol | ts.Node, string>()
  private readonly assigned = new Set<string>()

  /** Live, per-part identities. Merged declarations share an id, not a source location. */
  readonly itemByNode: ReadonlyMap<ts.Node, SourceItem | undefined> = this.nodes

  /** @param input - source files and identity helpers from the same Program. */
  constructor(private readonly input: SourceFactsInput) {}

  /**
   * Locate a written member, even when its name follows a modifier or decorator.
   * @param location - name position in this compiler face.
   * @returns the member's canonical id, absent for synthetic members.
   */
  memberAt(location: SourceLocation): string | undefined {
    return this.memberNames.get(location.file)?.get(`${String(location.line)}:${String(location.column)}`)
  }

  /**
   * Locate a declaration or expression without including its leading trivia.
   * @param node - a node from this face.
   * @returns the root-relative source range with an exclusive end.
   */
  range(node: ts.Node): SourceRange {
    const end = node.getSourceFile().getLineAndCharacterOfPosition(node.end)
    return { ...this.input.location(node), endLine: end.line + 1, endColumn: end.character + 1 }
  }

  /** Only otherwise indistinguishable names need an ordinal. */
  private idFor(identity: ts.Symbol | ts.Node, path: string): string {
    const existing = this.ids.get(identity)
    if (existing !== undefined) return existing
    let id = path
    for (let n = 2; this.assigned.has(id); n++) id = `${path}:${String(n)}`
    this.ids.set(identity, id)
    this.assigned.add(id)
    return id
  }

  /** Preserve exported ids and distinguish nested declarations by their enclosing names, not line numbers. */
  private symbolPath(symbol: ts.Symbol, base: string = this.input.symbolId(symbol)): string {
    const declaration = symbol.declarations?.[0]
    if (!declaration || ts.isSourceFile(declaration) || ts.isSourceFile(declaration.parent) || (ts.isVariableDeclaration(declaration)
      && ts.isVariableStatement(declaration.parent.parent) && ts.isSourceFile(declaration.parent.parent.parent))) return base
    const scope: string[] = []
    for (let node = declaration.parent; !ts.isSourceFile(node); node = node.parent) {
      if (!namedType(node) && !ts.isFunctionLike(node) && !memberDeclaration(node) && !ts.isModuleDeclaration(node)
        && !ts.isVariableDeclaration(node) && !ts.isParameter(node)) continue
      const name = ts.getNameOfDeclaration(node)
      if (!name || ts.isComputedPropertyName(name) || !('text' in name)) continue
      const stat = ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Static
      scope.push(`${stat ? 'static:' : ''}${encodeURIComponent(name.text)}`)
    }
    return `${base}@${scope.reverse().join('/')}`
  }

  /** A class uses its own name, or its direct const binding when anonymous. */
  private className(node: ts.ClassLikeDeclaration): ts.Identifier | undefined {
    if (node.name) return node.name
    let expression: ts.Node = node
    while (isValueWrapper(expression.parent)) expression = expression.parent
    const binding = expression.parent
    if (ts.isVariableDeclaration(binding) && ts.isIdentifier(binding.name)
      && ts.isVariableDeclarationList(binding.parent) && (binding.parent.flags & ts.NodeFlags.Const)) return binding.name
  }

  /** The unique-symbol type points to the key's declaration even through an import alias or a static property. */
  private uniqueKey(name: ts.ComputedPropertyName): { name: string; path: string } | undefined {
    const type = this.input.checker.getTypeAtLocation(name.expression)
    if (!(type.flags & ts.TypeFlags.UniqueESSymbol)) return undefined
    const raw = type.getSymbol()
    if (!raw) return undefined
    const key = this.input.resolveSymbol(raw)
    return { name: `__@${key.name}`, path: `symbol:${encodeURIComponent(this.symbolPath(key))}` }
  }

  /**
   * Register a declaration and its owner without visiting the implementation.
   * @param node - any node visited on this face.
   * @returns the identity of this written part, or undefined for external and unsupported nodes.
   */
  ref(node: ts.Node): SourceItem | undefined {
    if (!namedType(node) && !memberDeclaration(node) && !ts.isEnumMember(node)
      && !ts.isFunctionDeclaration(node) && !ts.isVariableDeclaration(node)) return undefined
    const { input, nodes, declarations } = this
    if (nodes.has(node)) return nodes.get(node)
    const { checker } = input
    const pkg = input.packageOf(node.getSourceFile().fileName)
    if (pkg === undefined || (ts.isVariableDeclaration(node) && !sourceFunction(node.initializer))) {
      nodes.set(node, undefined)
      return undefined
    }
    const objectField = ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)
    const property = objectField || ts.isPropertyDeclaration(node) || ts.isPropertySignature(node)
      || ts.isEnumMember(node) || ts.isParameter(node)
    const callable = property && checker.getNonNullableType(checker.getTypeAtLocation(node)).getCallSignatures().length > 0
    if (objectField) {
      // Keep object literal containers for nested members, not ordinary data fields.
      if (!callable && !(ts.isPropertyAssignment(node) && ts.isObjectLiteralExpression(sourceValue(node.initializer)))) return undefined
      if (assignmentTarget(node)) return undefined
    }
    const name = ts.isClassLike(node) ? this.className(node) : ts.getNameOfDeclaration(node)
    const parent = ts.isParameter(node) ? node.parent.parent : node.parent
    const owner = namedType(parent) ? this.ref(parent)?.id : undefined
    let kind: SourceItem['kind']
    if (namedType(node)) kind = 'type'
    else if (ts.isConstructorDeclaration(node)) kind = 'constructor'
    else if (ts.isFunctionDeclaration(node) || ts.isVariableDeclaration(node)) kind = 'function'
    else kind = 'member'
    const raw = name === undefined ? undefined : checker.getSymbolAtLocation(name)
    const symbol = raw === undefined ? undefined : input.resolveSymbol(raw)
    // A read/write property has one identity. Visit the getter first so both its primary record
    // and the order of its signature ranges are independent of the order of the two declarations.
    if (ts.isSetAccessorDeclaration(node)) {
      const getter = symbol?.declarations?.find(ts.isGetAccessorDeclaration)
      if (getter) this.ref(getter)
    }
    const key = name && ts.isComputedPropertyName(name) ? this.uniqueKey(name) : undefined
    const text = kind === 'constructor' ? 'constructor' : key?.name ?? symbol?.name
    if (text === undefined) {
      nodes.set(node, undefined)
      return undefined
    }
    const at = this.range(node)
    const flags = ts.getCombinedModifierFlags(node)
    const stat = ts.isEnumMember(node) || (flags & ts.ModifierFlags.Static) !== 0
    let form: SourceItem['form']
    if (ts.isClassLike(node)) form = 'class'
    else if (ts.isInterfaceDeclaration(node)) form = 'interface'
    else if (ts.isTypeAliasDeclaration(node)) form = 'alias'
    else if (ts.isEnumDeclaration(node)) form = 'enum'
    let member: SourceItem['member']
    if (ts.isMethodDeclaration(node) || ts.isMethodSignature(node)) member = 'method'
    else if (property) member = 'property'
    else if (ts.isGetAccessorDeclaration(node)) member = 'get'
    else if (ts.isSetAccessorDeclaration(node)) member = 'set'
    let visibility: SourceItem['visibility']
    if (name && ts.isPrivateIdentifier(name)) visibility = '#private'
    else if (flags & ts.ModifierFlags.Private) visibility = 'private'
    else if (flags & ts.ModifierFlags.Protected) visibility = 'protected'
    // A merged symbol may denote both a type and a function. Overloads still share the value declaration.
    const value = kind === 'function' && symbol && (symbol.flags & ts.SymbolFlags.Type) ? symbol.valueDeclaration : undefined
    const identity = value ?? symbol ?? node.parent
    // Reserve ':' for static, symbol and mapped tags and ordinals, without changing ordinary keys such as 'agent/start'.
    const segment = key?.path ?? text.replaceAll('%', '%25').replaceAll(':', '%3A')
    let path = `${pkg}:${at.file}#${segment}`
    if (owner !== undefined) path = `${owner}.${stat ? 'static:' : ''}${segment}`
    else if (symbol !== undefined) path = this.symbolPath(symbol, kind === 'member' ? path : undefined)
    const id = this.idFor(identity, value ? `${path}:value` : path)
    const nameAt = name === undefined ? undefined : input.location(name)
    if (kind === 'member' && nameAt) {
      const names = this.memberNames.get(nameAt.file) ?? new Map<string, string>()
      names.set(`${String(nameAt.line)}:${String(nameAt.column)}`, id)
      this.memberNames.set(nameAt.file, names)
    }
    const ownsName = nameAt !== undefined && (nameAt.line !== at.line || nameAt.column !== at.column)
    const block = memberDeclaration(node) ? parent.parent : parent
    const module = ts.isModuleBlock(block) && ts.isModuleDeclaration(block.parent) && ts.isStringLiteral(block.parent.name)
      ? block.parent.name.text : undefined
    const earlier = declarations.get(identity)
    const bases = [...earlier?.heritage ?? []]
    if (ts.isClassLike(node) || ts.isInterfaceDeclaration(node)) {
      for (const clause of node.heritageClauses ?? []) {
        const kind = clause.token === ts.SyntaxKind.ExtendsKeyword ? 'extends' : 'implements'
        for (const type of clause.types) {
          const rawBase = checker.getSymbolAtLocation(type.expression)
          if (!rawBase) continue
          let base = input.resolveSymbol(rawBase)
          if (ts.isClassLike(node) && kind === 'extends') {
            const { value } = sourceCallee(input, type.expression)
            const name = value && ts.isClassLike(value) ? this.className(value) : undefined
            if (name) {
              const actual = checker.getSymbolAtLocation(name)
              if (actual) base = input.resolveSymbol(actual)
            } else if (base.valueDeclaration && (ts.isParameter(base.valueDeclaration)
              || (ts.isVariableDeclaration(base.valueDeclaration) && base.valueDeclaration.initializer))) continue
          }
          const target = this.idFor(base, this.symbolPath(base))
          if (!bases.some(link => link.kind === kind && link.target === target)) bases.push({ kind, target })
        }
      }
    }
    const item: SourceItem = {
      id, name: text, kind, ...(owner === undefined ? {} : { owner }), ...(stat ? { static: true } : {}),
      package: pkg, at, ...(ownsName ? { nameAt } : {}), ...(module === undefined ? {} : { augmentation: module }),
      ...(bases.length ? { heritage: bases } : {}), ...(form === undefined ? {} : { form }), ...(callable ? { callable: true } : {}),
      ...(member === undefined ? {} : { member }), ...(visibility === undefined ? {} : { visibility }),
    }
    nodes.set(node, item)
    if (!earlier) declarations.set(identity, item)
    else {
      const implementation = !ts.isAccessor(node) && ts.isFunctionLike(node) && 'body' in node && node.body !== undefined
      const main = implementation ? item : earlier
      const part = implementation ? earlier : item
      const { at, augmentation } = part
      declarations.set(identity, {
        ...main, ...(bases.length ? { heritage: bases } : {}),
        parts: [...earlier.parts ?? [], { package: part.package, at, ...(augmentation === undefined ? {} : { augmentation }) }],
      })
    }
    return item
  }

  /**
   * Register a callable mapped property with no written member declaration.
   * @param owner - named type that exposes the instantiated property and supplies its source location.
   * @param name - checker-resolved property key.
   * @param signature - declaration supplying the call signature, if known.
   * @returns the property identity shared by all sightings of this owner and key.
   */
  mapped(owner: SourceItem, name: string, signature: SourceItem | undefined): SourceItem {
    const id = `${owner.id}.mapped:${encodeURIComponent(name)}`
    const earlier = this.declarations.get(id)
    const refs = earlier?.typeRefs ?? []
    if (earlier && (signature?.kind !== 'type' || refs.includes(signature.id))) return earlier
    const item: SourceItem = {
      id, name, owner: owner.id, at: owner.at, package: owner.package, kind: 'member', member: 'property', mapped: true, callable: true,
      ...(signature?.kind === 'type' ? { typeRefs: [...refs, signature.id] } : {}),
    }
    this.declarations.set(id, item)
    return item
  }

  /**
   * Find the declaration that contributes a call signature, including a branch of a conditional type.
   * @param declaration - written declaration of a checker-resolved signature.
   * @returns its indexed owner, not an enclosing function that only accepts or returns the signature.
   */
  signatureOwner(declaration: ts.SignatureDeclaration | ts.JSDocSignature): SourceItem | undefined {
    if (ts.isFunctionExpression(declaration) || ts.isArrowFunction(declaration)) {
      let parent = declaration.parent
      while (isValueWrapper(parent)) parent = parent.parent
      return this.ref(parent)
    }
    if (!ts.isCallSignatureDeclaration(declaration) && !ts.isFunctionTypeNode(declaration)) return this.ref(declaration)
    let node: ts.Node = ts.isCallSignatureDeclaration(declaration) ? declaration.parent : declaration
    if (ts.isInterfaceDeclaration(node)) return this.ref(node)
    let parent = node.parent
    while (ts.isParenthesizedTypeNode(parent) || ts.isIntersectionTypeNode(parent) || ts.isUnionTypeNode(parent)
      || (ts.isConditionalTypeNode(parent) && (node === parent.trueType || node === parent.falseType))) {
      node = parent
      parent = node.parent
    }
    if (ts.isTypeAliasDeclaration(parent) || ts.isVariableDeclaration(parent)
      || ts.isPropertySignature(parent) || ts.isPropertyDeclaration(parent) || ts.isParameter(parent)) return this.ref(parent)
    return undefined
  }

  /**
   * Follow written signatures to workspace dependencies, including those outside the selected roots.
   * @returns merged declarations and explicit mentions of indexed types across this face's authored sources.
   */
  finish(): { declarations: SourceItem[]; typeUses: SourceTypeUse[] } {
    const declarations = withTypeLinks(this.input, this, this.declarations.values())
    return { declarations, typeUses: typeOccurrences(this.input, this, this.declarations) }
  }
}
