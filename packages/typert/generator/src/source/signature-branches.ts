/** Call signature identities from one compiler face, including deferred generic branches. */
import ts from 'typescript'
import type { SourceFactsInput } from '../compiler/analyzer.ts'

/** Uninstantiated conditional types can hide both members and call signatures from the enclosing type. */
function branches(checker: ts.TypeChecker, type: ts.Type): ReadonlySet<ts.Type> {
  const types = new Set([type])
  for (const part of types) {
    if (part.isUnionOrIntersection()) {
      for (const branch of part.types) types.add(branch)
    } else if (part.flags & ts.TypeFlags.Conditional) {
      const { trueType, falseType } = (part as ts.ConditionalType).root.node
      types.add(checker.getTypeFromTypeNode(trueType))
      types.add(checker.getTypeFromTypeNode(falseType))
    }
  }
  return types
}

/**
 * Select calls to a type or one of its members, excluding signatures nested in parameters and return types.
 * @param input - the compiler face that owns the type.
 * @param type - the callable or member owner.
 * @param member - an explicit property name, or omit to select the type's own call signatures.
 * @returns candidate declaration identities across union, intersection and conditional branches on this face.
 */
export function sourceCallDeclarations(
  input: SourceFactsInput, type: ts.Type, member?: string,
): ReadonlySet<ts.SignatureDeclaration | ts.JSDocSignature> {
  const { checker } = input
  const declarations = new Set<ts.SignatureDeclaration | ts.JSDocSignature>()
  const types = branches(checker, type)
  const callables = new Set<ts.Type>()
  for (const part of types) {
    if (member === undefined) callables.add(part)
    else {
      const property = checker.getPropertyOfType(part, member)
      if (property) for (const branch of branches(checker, checker.getTypeOfSymbol(property))) callables.add(branch)
    }
  }
  for (const callable of callables) for (const { declaration } of callable.getCallSignatures()) {
    if (declaration) declarations.add(declaration)
  }
  return declarations
}
