/** Symbol-resolution helpers shared by gates that find references through the TypeScript checker. */

import ts from 'typescript'

/**
 * Read one property symbol from a type after removing undefined and null members.
 * @param checker - checker of the program that owns the type.
 * @param type - the type whose property is read.
 * @param name - the property name.
 * @returns the property symbol, or undefined when the type has no such property.
 */
export function propertyOf(checker: ts.TypeChecker, type: ts.Type, name: string): ts.Symbol | undefined {
  return checker.getNonNullableType(type).getProperty(name)
}

/**
 * Resolve an alias chain to the symbol whose declaration carries the API.
 * @param symbol - a symbol at a reference, possibly an import or export alias.
 * @param checker - checker of the program that owns the symbol.
 * @returns the target symbol, or undefined for a missing symbol or an alias cycle.
 */
export function resolveSymbol(symbol: ts.Symbol | undefined, checker: ts.TypeChecker): ts.Symbol | undefined {
  let current = symbol
  const visited = new Set<ts.Symbol>()
  while (current !== undefined && !visited.has(current)) {
    visited.add(current)
    if ((current.flags & ts.SymbolFlags.Alias) === 0) return current
    const next = checker.getAliasedSymbol(current)
    if (next === current) return current
    current = next
  }
  return undefined
}

/**
 * Whether an identifier is the declared name of its surrounding declaration rather than a reference.
 * @param node - the identifier to classify.
 * @returns `true` for import and export specifiers and declaration names.
 */
export function isDeclarationName(node: ts.Identifier): boolean {
  const parent = node.parent
  if (ts.isImportSpecifier(parent) || ts.isImportClause(parent) || ts.isNamespaceImport(parent)
    || ts.isExportSpecifier(parent)) return true
  if (ts.isPropertyAccessExpression(parent) || ts.isQualifiedName(parent)
    || ts.isShorthandPropertyAssignment(parent)) return false
  return ts.getNameOfDeclaration(parent as ts.Declaration | ts.Expression) === node
}

/**
 * Extend a set of names with every local name that renames one of them through an import or export specifier or a
 * default export and default import, across all given files, until no file adds a name. A default import name is added
 * once any file exports one of the names as `default`; callers resolve each candidate through the checker.
 * @param sources - files whose import and export specifiers can rename a name.
 * @param names - names to extend in place.
 * @returns the same set.
 */
export function addSpecifierAliases(sources: readonly ts.SourceFile[], names: Set<string>): Set<string> {
  const aliases: { from: string; to: string }[] = []
  for (const source of sources) {
    for (const statement of source.statements) {
      if (ts.isImportDeclaration(statement) && statement.importClause !== undefined) {
        if (statement.importClause.name !== undefined) aliases.push({ from: 'default', to: statement.importClause.name.text })
        const bindings = statement.importClause.namedBindings
        if (bindings !== undefined && ts.isNamedImports(bindings)) {
          for (const element of bindings.elements) {
            aliases.push({ from: (element.propertyName ?? element.name).text, to: element.name.text })
          }
        }
      }
      if (ts.isExportDeclaration(statement) && statement.exportClause !== undefined
        && ts.isNamedExports(statement.exportClause)) {
        for (const element of statement.exportClause.elements) {
          aliases.push({ from: (element.propertyName ?? element.name).text, to: element.name.text })
        }
      }
      if (ts.isExportAssignment(statement) && !statement.isExportEquals && ts.isIdentifier(statement.expression)) {
        aliases.push({ from: statement.expression.text, to: 'default' })
      }
    }
  }
  let changed = true
  while (changed) {
    changed = false
    for (const alias of aliases) {
      if (!names.has(alias.from) || names.has(alias.to)) continue
      names.add(alias.to)
      changed = true
    }
  }
  return names
}
