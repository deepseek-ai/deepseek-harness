/** Explicit references to indexed types in the borrowed Program's authored workspace sources. */
import ts from 'typescript'
import type { SourceFactsInput } from '../compiler/analyzer.ts'
import type { SourceDeclarations } from './declarations.ts'
import type { SourceItem, SourceTypeUse } from './model.ts'

function meaning(node: ts.Identifier): SourceTypeUse['kind'] | undefined {
  const parent = node.parent
  if (ts.isImportSpecifier(parent)) return node === parent.name ? 'import' : undefined
  if (ts.isImportClause(parent) || ts.isImportEqualsDeclaration(parent)) return 'import'
  if (ts.isExportSpecifier(parent)) return node === (parent.propertyName ?? parent.name) ? 'export' : undefined
  if (ts.isExportAssignment(parent)) return 'export'
  let name: ts.Node = node
  while (ts.isQualifiedName(name.parent) || ts.isPropertyAccessExpression(name.parent)) name = name.parent
  const owner = name.parent
  if (ts.isTypeQueryNode(owner) || (ts.isImportTypeNode(owner) && owner.isTypeOf)) return 'query'
  if (ts.isExpressionWithTypeArguments(owner) && ts.isHeritageClause(owner.parent)) return 'heritage'
  if (ts.isTypeReferenceNode(owner) || ts.isImportTypeNode(owner) || ts.isPartOfTypeNode(node)) return 'type'
  return 'value'
}

/**
 * Find explicit mentions of types already known to this face, including import aliases and ordinary function bodies.
 * @param input - the borrowed Program's authored sources and checker.
 * @param index - lexical owners and source ranges on this face.
 * @param declarations - canonical compiler identities of indexed declarations.
 * @returns one site per identifier, never a synthetic call or an inferred variable type.
 */
export function typeOccurrences(
  input: SourceFactsInput, index: SourceDeclarations, declarations: Pick<ReadonlyMap<ts.Symbol, SourceItem>, 'get'>,
): SourceTypeUse[] {
  const { checker } = input
  const { itemByNode: nodes } = index
  const uses: SourceTypeUse[] = []
  const targets = new Map<ts.Symbol, SourceItem | undefined>()
  const seenDocs = new Set<ts.JSDoc>()
  function record(node: ts.Identifier, pkg: string, container: SourceItem | undefined, doc = false): void {
    const parent = node.parent
    let raw: ts.Symbol | undefined
    if (ts.isExportSpecifier(parent)) raw = checker.getExportSpecifierLocalTargetSymbol(parent)
    else if (ts.isShorthandPropertyAssignment(parent) && parent.name === node) raw = checker.getShorthandAssignmentValueSymbol(parent)
    else raw = checker.getSymbolAtLocation(node)
    if (!raw) return
    if (!targets.has(raw)) {
      const symbol = input.resolveSymbol(raw)
      const item = declarations.get(symbol)
      targets.set(raw, item?.kind === 'type' ? item : undefined)
    }
    const item = targets.get(raw)
    if (!item || raw.declarations?.some(d => ts.getNameOfDeclaration(d) === node && !ts.isImportSpecifier(d)
      && !ts.isImportClause(d) && !ts.isImportEqualsDeclaration(d))) return
    const kind = doc ? 'doc' : meaning(node)
    if (!kind || ((kind === 'query' || kind === 'value') && item.form !== 'class' && item.form !== 'enum')) return
    uses.push({ target: item.id, package: pkg, at: index.range(node), kind,
      ...(container ? { container: container.id, enclosing: container.name } : {}) })
  }
  for (const file of input.workspaceSources) {
    const pkg = input.packageOf(file.fileName)
    if (!pkg) continue
    const visit = (node: ts.Node, enclosing?: SourceItem): void => {
      if (ts.isIdentifier(node)) { record(node, pkg, enclosing); return }
      const owner = nodes.get(node) ?? enclosing
      if (nodes.has(node) || ts.isStatement(node)) for (const doc of ts.getJSDocCommentsAndTags(node)) {
        if (!ts.isJSDoc(doc) || seenDocs.has(doc)) continue
        seenDocs.add(doc)
        const links = (part: ts.Node): void => {
          if (ts.isJSDocLinkLike(part)) {
            const mention = (name: ts.Node): void => {
              if (ts.isIdentifier(name)) record(name, pkg, owner, true)
              else ts.forEachChild(name, mention)
            }
            if (part.name) mention(part.name)
          } else ts.forEachChild(part, links)
        }
        links(doc)
      }
      ts.forEachChild(node, (child) => { visit(child, owner) })
    }
    visit(file)
  }
  return uses
}
