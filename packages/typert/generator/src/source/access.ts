/** Member access on the borrowed checker, independent of the meaning of the receiver. */
import ts from 'typescript'
import type { SourceFactsInput } from '../compiler/analyzer.ts'

/** One source member access. An empty property set means the key or receiver type is open. */
export interface SourceAccess {
  /** Expression before the access, or the object binding pattern whose type selects this property. */
  readonly receiver: ts.Expression | ts.ObjectBindingPattern
  readonly properties: readonly ts.Symbol[]
  readonly optional: boolean
}

function properties(checker: ts.TypeChecker, receiver: ts.Type, key: ts.Type): ts.Symbol[] {
  const result: ts.Symbol[] = []
  for (const type of key.isUnion() ? key.types : [key]) {
    let property: ts.Symbol | undefined
    if (type.isStringLiteral() || type.isNumberLiteral()) property = checker.getPropertyOfType(receiver, String(type.value))
    else if (type.flags & ts.TypeFlags.UniqueESSymbol) {
      property = checker.getPropertiesOfType(receiver).find(p => p.escapedName === (type as ts.UniqueESSymbolType).escapedName)
    }
    if (!property) return []
    result.push(property)
  }
  return result
}

/**
 * Look up an observed member on a candidate receiver without re-escaping its compiler key.
 * @param checker - the compiler face's checker.
 * @param receiver - one possible receiver type.
 * @param property - the member selected at the original access.
 * @returns that receiver's property, or undefined when it has no matching member.
 */
export function receiverProperty(checker: ts.TypeChecker, receiver: ts.Type, property: ts.Symbol): ts.Symbol | undefined {
  if (String(property.escapedName).startsWith('__')) {
    return checker.getPropertiesOfType(receiver).find(member => member.escapedName === property.escapedName)
  }
  return checker.getPropertyOfType(receiver, property.name)
}

/**
 * Identify fields, including constructor parameter properties but not ordinary parameters.
 * @param node - the source declaration to classify.
 * @returns whether the declaration stores a class field.
 */
export function fieldDeclaration(node: ts.Declaration): node is ts.PropertyDeclaration | ts.ParameterPropertyDeclaration {
  return ts.isPropertyDeclaration(node) || ts.isParameterPropertyDeclaration(node, node.parent)
}

function isConst(node: ts.VariableDeclaration): boolean {
  return ts.isVariableDeclarationList(node.parent) && (node.parent.flags & ts.NodeFlags.Const) !== 0
}

/**
 * Recognize parentheses and type-only wrappers around a source expression.
 * @param node - candidate wrapper around a value.
 * @returns whether this node can be traversed to or from its inner expression.
 */
export function isValueWrapper(node: ts.Node): node is ts.Expression & { readonly expression: ts.Expression } {
  return ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node) || ts.isSatisfiesExpression(node)
    || ts.isAsExpression(node) || ts.isTypeAssertionExpression(node) || ts.isExpressionWithTypeArguments(node)
}

/**
 * Strip parentheses and type-only wrappers from a callee or initializer.
 * @param node - the written expression.
 * @returns the inner source expression, without following aliases or changing checker type queries.
 */
export function sourceValue(node: ts.Expression): ts.Expression {
  while (isValueWrapper(node)) node = node.expression
  return node
}

/**
 * Identify an inline function without following a reference to another declaration.
 * @param initializer - the written initializer, if present.
 * @returns the function owned by the declaration, including through type-only wrappers.
 */
export function sourceFunction(initializer: ts.Expression | undefined): ts.ArrowFunction | ts.FunctionExpression | undefined {
  if (!initializer) return
  const value = sourceValue(initializer)
  if (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) return value
}

/** Collect the written object binding path from leaf to root. */
function bindingPath(checker: ts.TypeChecker, binding: ts.BindingElement): {
  steps: SourceAccess[]
  initializer: ts.Expression | undefined
} | undefined {
  const steps: SourceAccess[] = []
  let owner: ts.Node = binding
  while (ts.isBindingElement(owner)) {
    if (!ts.isObjectBindingPattern(owner.parent) || owner.initializer || owner.dotDotDotToken) return
    const receiver = checker.getNonNullableType(checker.getTypeAtLocation(owner.parent))
    const name = owner.propertyName ?? owner.name
    let members: ts.Symbol[]
    if (ts.isComputedPropertyName(name)) members = properties(checker, receiver, checker.getTypeAtLocation(name.expression))
    else {
      if (!ts.isIdentifier(name) && !ts.isStringLiteralLike(name) && !ts.isNumericLiteral(name)) return
      const property = checker.getPropertyOfType(receiver, name.text)
      members = property ? [property] : []
    }
    steps.push({ receiver: owner.parent, properties: members, optional: false })
    owner = owner.parent.parent
  }
  if (ts.isParameter(owner)) return { steps, initializer: undefined }
  if (ts.isVariableDeclaration(owner) && isConst(owner)) return { steps, initializer: owner.type ? undefined : owner.initializer }
}

/**
 * Follow written member accesses and transparent const initializers, not execution or assignments.
 * @param input - the face containing the access.
 * @param expression - value expression, such as the callee of a call.
 * @returns accesses in receiver order and the root's source declaration, if known.
 */
export function sourceCallee(input: SourceFactsInput, expression: ts.Expression): {
  path: readonly SourceAccess[]
  value: ts.Declaration | undefined
} {
  const { checker } = input
  const path: SourceAccess[] = []
  const aliases = new Set<ts.Node>()
  let node = expression
  while (true) {
    node = sourceValue(node)
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      let members: ts.Symbol[]
      if (ts.isPropertyAccessExpression(node)) {
        const property = checker.getSymbolAtLocation(node.name)
        members = property ? [property] : []
      } else {
        const receiver = checker.getNonNullableType(checker.getTypeAtLocation(node.expression))
        members = properties(checker, receiver, checker.getTypeAtLocation(node.argumentExpression))
      }
      path.push({ receiver: node.expression, properties: members, optional: node.questionDotToken !== undefined })
      node = node.expression
    } else if (ts.isIdentifier(node) || node.kind === ts.SyntaxKind.SuperKeyword) {
      const symbol = ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node
        ? checker.getShorthandAssignmentValueSymbol(node.parent) : checker.getSymbolAtLocation(node)
      const variable = symbol && input.resolveSymbol(symbol).valueDeclaration
      if (!variable) break
      if (aliases.has(variable)) return { path: [], value: undefined }
      aliases.add(variable)
      if (ts.isBindingElement(variable)) {
        const binding = bindingPath(checker, variable)
        if (!binding) break
        path.push(...binding.steps)
        if (!binding.initializer) break
        node = binding.initializer
        continue
      }
      // A typed alias can identify the function value, but a retyped receiver may expose different members.
      if (!ts.isVariableDeclaration(variable) || !isConst(variable) || !variable.initializer || (path.length && variable.type)
        || sourceFunction(variable.initializer)) {
        return { path: path.reverse(), value: variable }
      }
      node = variable.initializer
    } else if (ts.isClassExpression(node)) return { path: path.reverse(), value: node }
    else break
  }
  return { path: path.reverse(), value: undefined }
}

/**
 * Identify source function references in a property initializer by compiler symbols and signatures.
 * @param input - the compiler face that owns the initializer.
 * @param property - the object property whose initializer may forward another property.
 * @returns referenced function declarations, not declarations that merely share a structural signature.
 */
export function referencedFunctions(
  input: SourceFactsInput, property: ts.PropertyAssignment | ts.ShorthandPropertyAssignment,
): readonly ts.Declaration[] {
  const { checker } = input
  const seen = new Set<ts.Declaration>()
  const resolve = (declaration: ts.Declaration): readonly ts.Declaration[] => {
    if (seen.has(declaration)) return []
    seen.add(declaration)
    if (ts.isFunctionDeclaration(declaration)) {
      const symbol = declaration.name && checker.getSymbolAtLocation(declaration.name)
      return [symbol && input.resolveSymbol(symbol).valueDeclaration || declaration]
    }
    if (ts.isMethodDeclaration(declaration)) {
      const symbol = checker.getSymbolAtLocation(declaration.name)
      return symbol?.declarations?.filter(node => ts.isMethodDeclaration(node) && node.body !== undefined) ?? []
    }
    if (ts.isArrowFunction(declaration) || ts.isFunctionExpression(declaration)) {
      let parent = declaration.parent
      while (isValueWrapper(parent)) parent = parent.parent
      if (ts.isVariableDeclaration(parent) || ts.isPropertyAssignment(parent) || ts.isPropertyDeclaration(parent)
        || (ts.isParameter(parent) && fieldDeclaration(parent))) return [parent]
      return []
    }
    if (ts.isVariableDeclaration(declaration) || ts.isPropertyAssignment(declaration) || fieldDeclaration(declaration)) {
      if (sourceFunction(declaration.initializer)) return [declaration]
      return declaration.initializer ? references(declaration.initializer) : []
    }
    if (ts.isShorthandPropertyAssignment(declaration)) return references(declaration.name)
    return []
  }
  const references = (expression: ts.Expression): readonly ts.Declaration[] => {
    const { path, value } = sourceCallee(input, expression)
    const access = path.at(-1)
    if (access) return access.properties.flatMap(property => input.resolveSymbol(property).declarations ?? []).flatMap(resolve)
    if (value) return resolve(value)
    const type = checker.getNonNullableType(checker.getTypeAtLocation(expression))
    return (type.isUnion() ? type.types : [type]).flatMap(type => type.getCallSignatures()
      .flatMap(signature => signature.declaration ? resolve(signature.declaration) : []))
  }
  return [...new Set(resolve(property))]
}
