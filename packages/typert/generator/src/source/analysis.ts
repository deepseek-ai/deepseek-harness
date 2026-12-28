/** One source analysis per borrowed compiler face. Only the synchronous projection sees syntax nodes. */
import ts from 'typescript'
import type { SourceFactsInput } from '../compiler/analyzer.ts'
import type { SourceLocation, TypertFace } from '../model/model.ts'
import type { SourceAccess } from './access.ts'
import { SourceDeclarations } from './declarations.ts'
import { SourceMembers } from './members.ts'
import type { SourceCallBinding, SourceItem, SourceRange, SourceTypeUse } from './model.ts'
import { sourceCallDeclarations } from './signature-branches.ts'

/** The written site of one call or construction, not a count of runtime invocations. */
export interface SourceCall extends SourceCallBinding {
  readonly kind: 'call' | 'new' | 'super'
  readonly package: string
  readonly at: SourceRange
  /** Nearest indexed lexical declaration, including the owner of a named inline function. */
  readonly container?: string
}

/** Compiler-independent source results. All lookups are local to this face and share its declaration objects. */
export class SourceSnapshot {
  readonly #byId = new Map<string, number>()
  readonly #aliases: ReadonlyMap<string, readonly string[]>
  #members?: ReadonlyMap<string | undefined, SourceItem[]>
  #callers?: ReadonlyMap<string | undefined, SourceCall[]>
  #inheritedConstructions?: ReadonlyMap<string, SourceCall[]>
  #references?: ReadonlyMap<string, SourceTypeUse[]>

  /**
   * @param face - the compiler face that resolved these declarations.
   * @param files - authored sources scanned for calls.
   * @param declarations - complete, merged declarations of this face.
   * @param calls - call and construction sites in source order.
   * @param typeUses - explicit references, independent of the call graph.
   * @param aliases - object properties grouped by source function references in their initializer.
   */
  constructor(
    readonly face: TypertFace, readonly files: readonly string[], readonly declarations: readonly SourceItem[],
    readonly calls: readonly SourceCall[], readonly typeUses: readonly SourceTypeUse[],
    aliases: ReadonlyMap<string, readonly string[]>,
  ) {
    this.#aliases = aliases
    for (const [index, item] of declarations.entries()) this.#byId.set(item.id, index)
  }

  /**
   * Look up a declaration on this face.
   * @param id - declaration id.
   * @returns the corresponding declaration, if present.
   */
  declaration(id: string): SourceItem | undefined {
    const index = this.#byId.get(id)
    return index === undefined ? undefined : this.declarations[index]
  }

  /**
   * Position of an item within the completed face's declaration order.
   * @param id - declaration id on this face.
   * @returns its index, or -1 if absent.
   */
  indexOf(id: string): number { return this.#byId.get(id) ?? -1 }

  /**
   * List immediate members, including fields of an inline declaration, not inherited members.
   * @param id - declaring type or enclosing declaration id.
   * @returns members in declaration order, including mapped members.
   */
  membersOf(id: string): readonly SourceItem[] {
    this.#members ??= Map.groupBy(this.declarations, item => item.owner ?? item.parent)
    return this.#members.get(id) ?? []
  }

  /**
   * Find exact calls without promoting candidates or signature references.
   * @param id - callee id.
   * @returns physical call and construction sites.
   */
  callersOf(id: string): readonly SourceCall[] {
    this.#callers ??= Map.groupBy(this.calls, call => call.target)
    return this.#callers.get(id) ?? []
  }

  /**
   * Find constructions associated with a base class through source heritage declarations.
   * @param id - constructor declaration id, or class id for an implicit constructor.
   * @returns physical new and super expressions, without counting them as direct calls to the base constructor.
   */
  inheritedConstructionsOf(id: string): readonly SourceCall[] {
    if (!this.#inheritedConstructions) {
      const constructions = new Map<string, SourceCall[]>()
      for (const call of this.calls) {
        if ((call.kind !== 'new' && call.kind !== 'super') || !call.target || call.candidates) continue
        const derived = this.declaration(call.target)
        if (derived?.kind !== 'type' || derived.form !== 'class') continue
        const bases = new Set(derived.heritage?.filter(link => link.kind === 'extends').map(link => link.target))
        for (const base of bases) {
          const parent = this.declaration(base)
          if (parent?.kind !== 'type' || parent.form !== 'class') continue
          const constructor = this.membersOf(parent.id).find(member => member.kind === 'constructor')
          const target = constructor ?? parent
          const list = constructions.get(target.id) ?? []
          list.push(call)
          constructions.set(target.id, list)
          // An explicit constructor's super expression is a separate physical source site.
          if (constructor) continue
          for (const link of parent.heritage ?? []) if (link.kind === 'extends') bases.add(link.target)
        }
      }
      this.#inheritedConstructions = constructions
    }
    return this.#inheritedConstructions.get(id) ?? []
  }

  /**
   * Find object properties whose initializers reference a callable's source declaration.
   * @param id - function or object member declaration id on this face.
   * @returns property ids independent of writes and execution, distinct from calls to the function itself.
   */
  aliasesOf(id: string): readonly string[] { return this.#aliases.get(id) ?? [] }

  /**
   * Find explicit type uses inside and outside the call graph.
   * @param id - referenced type id.
   * @returns the written reference sites.
   */
  referencesTo(id: string): readonly SourceTypeUse[] {
    this.#references ??= Map.groupBy(this.typeUses, use => use.target)
    return this.#references.get(id) ?? []
  }
}

/** Root selection sees only the face name and exports, not a partially populated declaration index. */
export type SourceContext = Pick<SourceFactsInput, 'face' | 'exportsAt'>

/** Syntax paired with an already resolved call. The declaration is absent for ambiguous targets. */
export interface SourceCallSite {
  readonly node: ts.CallExpression | ts.NewExpression
  readonly call: SourceCall
  readonly declaration: ts.SignatureDeclaration | ts.JSDocSignature | undefined
  readonly path: readonly SourceAccess[]
}

/** A variable or property whose initializer a source reader can interpret in its lexical scope. */
export interface SourceInitializerSite {
  readonly node: ts.VariableDeclaration | ts.PropertyDeclaration
  readonly package: string
  readonly enclosing: string | undefined
}

/** Completed source data and read-only queries for a synchronous projection. Do not return compiler objects. */
export interface SourceFace extends Pick<SourceFactsInput, 'face' | 'checker' | 'location' | 'resolveSymbol'> {
  /** The plain result; it contains no syntax nodes or query closures. */
  readonly snapshot: SourceSnapshot
  /** Call and initializer sites interleaved in source order, excluding declaration files. */
  readonly sites: readonly (SourceCallSite | SourceInitializerSite)[]
  /** Public members and their owners, by selected root. All ids belong to this snapshot. */
  readonly surface: ReadonlyMap<string, ReadonlySet<string>>
  /** Locate syntax on this face, with an exclusive end position. */
  readonly range: (node: ts.Node) => SourceRange
  /** Select a type's own call signatures or those of one member, including deferred generic branches. */
  callDeclarations(type: ts.Type, member?: string): ReadonlySet<ts.SignatureDeclaration | ts.JSDocSignature>
  /** Query the same binding that the source scan recorded for this expression. */
  callAt(node: ts.CallExpression | ts.NewExpression): SourceCallSite | undefined
  /** Explicit uses of a value declaration in a lexical scope, excluding its own name. */
  valueReferences(declaration: ts.NamedDeclaration, scope: ts.Node): readonly ts.Identifier[]
  /** Resolve a written declaration to its completed record without adding anything to the snapshot. */
  declarationOf(node: ts.Node): SourceItem | undefined
  /** Resolve a written member name to its completed declaration. Synthetic mapped members have no name position. */
  memberAt(location: SourceLocation): SourceItem | undefined
}

/** Choose how far to follow the public properties of a named declaration, never through method results. */
export interface SourceRoot {
  readonly declaration: ts.InterfaceDeclaration | ts.ClassDeclaration | ts.TypeAliasDeclaration
  readonly traversal: 'direct' | 'nested'
}

/** Select roots before analysis, then synchronously project the completed face. `all` exposes every type as a nested root. */
export type SourceProjection<T> = (context: SourceContext) => {
  readonly roots: readonly SourceRoot[] | 'all'
  readonly read: (face: SourceFace) => T
}

/**
 * Resolve the selected face completely before exposing any indexed declarations to a reader.
 * @param input - one open compiler face owned by WorkspaceAnalyzer.
 * @param project - optional synchronous selection and projection, otherwise return plain data.
 * @returns a projection or the compiler-independent snapshot.
 */
export function analyzeSourceFace<T>(input: SourceFactsInput, project?: SourceProjection<T>): SourceSnapshot | T {
  const index = new SourceDeclarations(input)
  const members = new SourceMembers(input, index)
  const plan = project?.({ face: input.face, exportsAt: file => input.exportsAt(file) })
  const roots = new Map<string, SourceRoot['traversal']>()
  if (plan && plan.roots !== 'all') for (const { declaration, traversal } of plan.roots) {
    const item = index.ref(declaration)
    if (!item) continue
    if (roots.get(item.id) !== 'nested') roots.set(item.id, traversal)
    if (!ts.isTypeAliasDeclaration(declaration)) for (const member of declaration.members) index.ref(member)
  }
  const files: string[] = [], calls: SourceCall[] = []
  const sites: (SourceCallSite | SourceInitializerSite)[] = []
  const byCall = new Map<ts.Node, SourceCallSite>()
  for (const file of input.files) {
    const pkg = input.packageOf(file.fileName)
    if (pkg === undefined) continue
    if (!file.isDeclarationFile) files.push(input.location(file).file)
    const visit = (node: ts.Node, enclosing?: string): void => {
      const item = index.ref(node)
      const owner = ts.isArrowFunction(node) || ts.isFunctionExpression(node) ? index.signatureOwner(node) : item
      const container = owner?.id ?? enclosing
      if (!file.isDeclarationFile && (ts.isCallExpression(node) || ts.isNewExpression(node))) {
        let kind: SourceCall['kind'] = 'call'
        if (ts.isNewExpression(node)) kind = 'new'
        else if (node.expression.kind === ts.SyntaxKind.SuperKeyword) kind = 'super'
        const { binding, declaration, path } = members.resolve(node)
        const call = { at: index.range(node), package: pkg, kind, ...(container === undefined ? {} : { container }), ...binding }
        calls.push(call)
        if (plan) {
          const site = { node, call, declaration, path }
          byCall.set(node, site)
          sites.push(site)
        }
      } else if (plan && !file.isDeclarationFile && (ts.isVariableDeclaration(node) || ts.isPropertyDeclaration(node))) {
        sites.push({ node, package: pkg, enclosing })
      }
      ts.forEachChild(node, (child) => { visit(child, container) })
    }
    visit(file)
  }
  const surface = new Map<string, ReadonlySet<string>>()
  if (plan) for (const [node, item] of index.itemByNode) {
    if (item?.kind !== 'type' || surface.has(item.id)) continue
    const traversal = plan.roots === 'all' ? 'nested' : roots.get(item.id)
    if (traversal) surface.set(item.id, members.surface(input.checker.getTypeAtLocation(node), traversal))
  }
  const { declarations, typeUses } = index.finish()
  const snapshot = new SourceSnapshot(input.face, files, declarations, calls, typeUses, members.functionAliases())
  if (!plan) return snapshot
  return plan.read({
    face: input.face, checker: input.checker, snapshot, sites, surface,
    location: node => input.location(node), resolveSymbol: symbol => input.resolveSymbol(symbol), range: node => index.range(node),
    callAt: node => byCall.get(node),
    callDeclarations: (type, member) => sourceCallDeclarations(input, type, member),
    valueReferences(declaration, scope) {
      const refs: ts.Identifier[] = []
      const visit = (node: ts.Node): void => {
        if (ts.isIdentifier(node) && node !== declaration.name) {
          const symbol = ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node
            ? input.checker.getShorthandAssignmentValueSymbol(node.parent) : input.checker.getSymbolAtLocation(node)
          if (symbol?.valueDeclaration === declaration) refs.push(node)
        } else ts.forEachChild(node, visit)
      }
      visit(scope)
      return refs
    },
    declarationOf(node) {
      const part = index.itemByNode.get(node)
      return part && snapshot.declaration(part.id)
    },
    memberAt(location) {
      const id = index.memberAt(location)
      return id === undefined ? undefined : snapshot.declaration(id)
    },
  })
}
