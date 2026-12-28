/** Written declarations, their documentation and references in the printed signature. */
import ts from 'typescript'
import type { SourceFactsInput } from '../compiler/analyzer.ts'
import { sourceFunction } from './access.ts'
import type { SourceDeclarations } from './declarations.ts'
import type { SourceItem } from './model.ts'

type Link = NonNullable<SourceItem['signatureLinks']>[number]

interface Surface {
  signatures: Set<string>
  signature: string
  links: Link[]
  docs: Set<string>
  typeRefs: Set<string>
  valueRefs: Set<string>
  parent?: string
}

type NamedType = ts.ClassLikeDeclaration | ts.InterfaceDeclaration | ts.TypeAliasDeclaration | ts.EnumDeclaration

/**
 * Select declarations that can contribute the type side of a symbol.
 * @param node - declaration candidate in the current Program.
 * @returns whether this declaration can supply a named type in a signature.
 */
export function namedType(node: ts.Node): node is NamedType {
  return ts.isClassLike(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isEnumDeclaration(node)
}

/** An embedded implementation is not part of a declaration signature. */
function containsBody(node: ts.Node): boolean {
  return (ts.isFunctionLike(node) && 'body' in node && node.body !== undefined) || ts.isClassLike(node)
    || ts.forEachChild(node, containsBody) === true
}

/** An explicit undefined constituent already documents how to request the default. */
function includesUndefined(type: ts.TypeNode): boolean {
  if (ts.isParenthesizedTypeNode(type)) return includesUndefined(type.type)
  return type.kind === ts.SyntaxKind.UndefinedKeyword || (ts.isUnionTypeNode(type) && type.types.some(includesUndefined))
}

/**
 * Join annotations to same-Program declarations. Only type syntax is traversed for references;
 * a local variable in a method body is not part of its contract.
 * @param input - compiler face that assigned the declaration symbols.
 * @param index - live declaration index; newly registered signature dependencies join this traversal once.
 * @param items - live records keyed by merged symbol, read after the traversal finishes.
 * @returns declarations with their written signatures and direct references to types and queried values.
 */
export function withTypeLinks(
  input: SourceFactsInput, index: SourceDeclarations, items: Iterable<SourceItem>,
): SourceItem[] {
  const { itemByNode: nodes } = index
  const references = new WeakMap<ts.Identifier, string>()
  const print = (node: ts.Node) => input.printSource([node], references).text
  function enumSignature(member: ts.EnumMember): string {
    const key = print(member.name)
    const value = input.checker.getConstantValue(member)
    if (value !== undefined) return `${key} = ${typeof value === 'string' ? JSON.stringify(value) : String(value)}`
    if (!member.initializer) return key
    const expression = containsBody(member.initializer) ? '<computed>' : print(member.initializer)
    return `${key} = ${expression}`
  }
  const surfaces = new Map<string, Surface>()
  // A function and an interface can share a symbol. A class or enum has one declaration for both roles.
  const typeTargets = new Map<ts.Symbol, SourceItem | undefined>()
  const valueTargets = new Map<ts.Symbol, SourceItem | undefined>()
  function targetOf(name: ts.Node, query = false): SourceItem | undefined {
    const raw = input.checker.getSymbolAtLocation(name)
    if (!raw) return
    const symbol = input.resolveSymbol(raw)
    const wantType = !query || (symbol.flags & (ts.SymbolFlags.Class | ts.SymbolFlags.Enum | ts.SymbolFlags.EnumMember)) !== 0
    const targets = wantType ? typeTargets : valueTargets
    if (targets.has(symbol)) return targets.get(symbol)
    let target: SourceItem | undefined
    for (const part of symbol.declarations ?? []) {
      const declaration = ts.isEnumMember(part) ? part.parent : part
      if (namedType(declaration) !== wantType) continue
      const file = declaration.getSourceFile().fileName
      if (/[\\/]node_modules[\\/]/u.test(file) || !input.packageOf(file)) continue
      const item = index.ref(declaration)
      if (item) target = item
    }
    targets.set(symbol, target)
    return target
  }
  for (const [node, item] of nodes) {
    if (!item) continue
    const surface: Surface = surfaces.get(item.id) ?? {
      signatures: new Set(), signature: '', links: [], docs: new Set(), typeRefs: new Set(), valueRefs: new Set(),
    }
    surfaces.set(item.id, surface)
    if (item.kind === 'member' && !item.owner && (ts.isTypeLiteralNode(node.parent) || ts.isObjectLiteralExpression(node.parent))) {
      const ancestor = ts.findAncestor(node.parent, parent => nodes.get(parent) !== undefined || ts.isBlock(parent))
      const parent = ancestor && nodes.get(ancestor)
      if (parent && (ts.isTypeLiteralNode(node.parent) || parent.member === 'property')) surface.parent = parent.id
    }
    for (const doc of ts.getJSDocCommentsAndTags(node)) {
      if (!ts.isJSDoc(doc)) continue
      const text = doc.getText().slice(3, -2).replace(/^[\t ]*\* ?/gm, '').replaceAll('\r\n', '\n').trim()
      if (text) surface.docs.add(text)
    }
    const visit = (part: ts.Node): void => {
      let name: ts.Node | undefined
      if (ts.isTypeReferenceNode(part)) name = part.typeName
      else if (ts.isTypeQueryNode(part)) name = part.exprName
      else if (ts.isImportTypeNode(part)) name = part.qualifier
      else if (ts.isExpressionWithTypeArguments(part)) name = part.expression
      if (name) {
        const target = targetOf(name, ts.isTypeQueryNode(part) || (ts.isImportTypeNode(part) && part.isTypeOf))
        if (target?.kind === 'type') {
          surface.typeRefs.add(target.id)
          let token = name
          if (ts.isQualifiedName(name)) token = name.right
          else if (ts.isPropertyAccessExpression(name)) token = name.name
          if (ts.isIdentifier(token)) references.set(token, target.id)
        } else if (target) surface.valueRefs.add(target.id)
      }
      if (ts.isTypeLiteralNode(part)) for (const member of part.members) index.ref(member)
      ts.forEachChild(part, visit)
    }
    const add = (...parts: (ts.Node | string)[]): void => {
      for (const part of parts) if (typeof part !== 'string') visit(part)
      const { text, spans: links } = input.printSource(parts, references)
      // Two augmentations can print the same local alias but refer to different declarations.
      const key = JSON.stringify([text, links])
      if (surface.signatures.has(key)) return
      surface.signatures.add(key)
      if (surface.signature) surface.signature += '\n'
      const offset = surface.signature.length
      for (const { start, end, target } of links) surface.links.push({ start: offset + start, end: offset + end, target })
      surface.signature += text
    }
    const generics = (params?: readonly ts.TypeParameterDeclaration[]) => {
      if (!params?.length) return []
      return ['<', ...params.flatMap((param, i) => i ? [', ', param] : [param]), '>']
    }
    const callable = (fn: ts.SignatureDeclaration): void => {
      const parts: (ts.Node | string)[] = [label, ...generics(fn.typeParameters), '(']
      for (const [index, param] of fn.parameters.entries()) {
        const name = ts.isIdentifier(param.name) ? param.name.text : `arg${String(index)}`
        if (index) parts.push(', ')
        const optional = !param.dotDotDotToken && input.checker.isOptionalParameter(param)
        parts.push(`${param.dotDotDotToken ? '...' : ''}${name}${optional ? '?' : ''}`)
        const { type } = param
        if (!type) continue
        parts.push(': ')
        // A default before a required argument accepts undefined but still occupies a position.
        if (param.initializer && !optional && !includesUndefined(type)) {
          if (ts.isFunctionTypeNode(type) || ts.isConstructorTypeNode(type) || ts.isConditionalTypeNode(type)) parts.push('(', type, ')')
          else parts.push(type)
          parts.push(' | undefined')
        } else parts.push(type)
      }
      parts.push(')')
      if (fn.type) parts.push(': ', fn.type)
      add(...parts)
    }
    const optional = 'questionToken' in node && node.questionToken ? '?' : ''
    const modifiers = ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined
    const readonly = modifiers?.some(m => m.kind === ts.SyntaxKind.ReadonlyKeyword)
    const abstract = modifiers?.some(m => m.kind === ts.SyntaxKind.AbstractKeyword)
    const name = ts.isClassElement(node) || ts.isTypeElement(node) || ts.isPropertyAssignment(node) ? node.name : undefined
    // Symbol names omit literal quoting and can include Program-local numbers for computed keys.
    let spelling = item.name
    if (name && (ts.isStringLiteral(name) || ts.isComputedPropertyName(name))) {
      spelling = containsBody(name) ? '<computed>' : print(name)
    }
    let label = `${readonly ? 'readonly ' : ''}${spelling}${optional}`
    if (abstract && item.kind === 'member') {
      if (ts.isGetAccessorDeclaration(node)) label = `get ${label}`
      if (ts.isSetAccessorDeclaration(node)) label = `set ${label}`
      label = `abstract ${label}`
    }
    if (ts.isEnumDeclaration(node)) {
      const prefix = node.modifiers?.some(m => m.kind === ts.SyntaxKind.ConstKeyword) ? 'const ' : ''
      for (const member of node.members) index.ref(member)
      add(`${prefix}enum ${label} { ${node.members.map(enumSignature).join(', ')} }`)
    } else if (ts.isEnumMember(node)) add(enumSignature(node))
    else if (ts.isTypeAliasDeclaration(node)) add(`type ${label}`, ...generics(node.typeParameters), ' = ', node.type)
    else if (ts.isInterfaceDeclaration(node) || ts.isClassLike(node)) {
      const heritage: (ts.Node | string)[] = []
      for (const clause of node.heritageClauses ?? []) {
        heritage.push(clause.token === ts.SyntaxKind.ExtendsKeyword ? ' extends ' : ' implements ')
        for (const [index, type] of clause.types.entries()) {
          if (index) heritage.push(', ')
          heritage.push(containsBody(type) ? '<computed>' : type)
        }
      }
      add(`${abstract ? 'abstract ' : ''}${item.form} ${label}`, ...generics(node.typeParameters), ...heritage)
      for (const member of node.members) {
        index.ref(member)
        if (ts.isConstructorDeclaration(member)) for (const param of member.parameters) index.ref(param)
        if (ts.isCallSignatureDeclaration(member) || ts.isConstructSignatureDeclaration(member) || ts.isIndexSignatureDeclaration(member)) {
          add(member)
        }
      }
    } else if (ts.isFunctionLike(node)) callable(node)
    else if (ts.isShorthandPropertyAssignment(node)) add(label)
    else if (ts.isPropertySignature(node) || ts.isPropertyDeclaration(node) || ts.isVariableDeclaration(node)
      || ts.isParameter(node) || ts.isPropertyAssignment(node)) {
      if (!ts.isPropertyAssignment(node) && node.type) add(`${label}: `, node.type)
      else {
        const value = !ts.isPropertySignature(node) && sourceFunction(node.initializer)
        if (value) callable(value)
        else add(label)
      }
    }
  }
  return Array.from(items, (item) => {
    const surface = surfaces.get(item.id)
    if (!surface) return item
    return { ...item, ...(surface.parent ? { parent: surface.parent } : {}),
      ...(surface.typeRefs.size ? { typeRefs: [...surface.typeRefs] } : {}),
      ...(surface.valueRefs.size ? { valueRefs: [...surface.valueRefs] } : {}),
      ...(surface.signatures.size ? { signature: surface.signature } : {}),
      ...(surface.links.length ? { signatureLinks: surface.links } : {}),
      ...(surface.docs.size ? { doc: [...surface.docs].join('\n') } : {}) }
  })
}
