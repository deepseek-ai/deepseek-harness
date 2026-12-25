/** Read only written literal data; an initializer is never executed. */
import { readFileSync } from 'node:fs'
import ts from 'typescript'
import { TypertAnalysisError } from './compiler/analyzer.ts'

/**
 * Read one named declaration containing literal strings, arrays, or records.
 * @param file - the source file holding the declaration.
 * @param name - exact name as written.
 * @returns the literal data; unsupported expressions fail without evaluation.
 */
export function literalDeclaration(file: ts.SourceFile, name: string): unknown {
  const read = (node: ts.Expression): unknown => {
    if (ts.isStringLiteralLike(node)) return node.text
    if (ts.isArrayLiteralExpression(node)) return node.elements.map(read)
    if (ts.isObjectLiteralExpression(node)) return Object.fromEntries(node.properties.map((property) => {
      if (!ts.isPropertyAssignment(property) || !ts.isIdentifier(property.name) && !ts.isStringLiteralLike(property.name)) {
        throw new TypertAnalysisError(`${file.fileName}: ${name} requires literal properties`)
      }
      return [property.name.text, read(property.initializer)]
    }))
    if (ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isParenthesizedExpression(node)) return read(node.expression)
    throw new TypertAnalysisError(`${file.fileName}: ${name} requires literal package declarations`)
  }
  for (const statement of file.statements) {
    if (!ts.isVariableStatement(statement)) continue
    for (const declaration of statement.declarationList.declarations) {
      if (ts.isIdentifier(declaration.name) && declaration.name.text === name && declaration.initializer !== undefined) {
        return read(declaration.initializer)
      }
    }
  }
  throw new TypertAnalysisError(`${file.fileName}: missing ${name} declaration`)
}

/**
 * Read a source data file once, rather than starting a Program or evaluating the module.
 * @param file - the caller-selected source file.
 * @param names - declaration names requested by the product code.
 * @returns their literal data by declaration name.
 */
export function readSourceLiterals(file: string, names: readonly string[]): Readonly<Record<string, unknown>> {
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest)
  return Object.fromEntries(names.map(name => [name, literalDeclaration(source, name)]))
}
