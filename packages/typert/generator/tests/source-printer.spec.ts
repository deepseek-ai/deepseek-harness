import ts from 'typescript'
import { expect, it } from 'vitest'
import { createSourcePrinter } from '../src/source/printer.ts'

it('measures selected identifiers after printing, including escaped names after literal NULs', () => {
  const file = ts.createSourceFile('fixture.ts', "type Value = ['\0\0', /* note */ \\u0056alue, Value]", ts.ScriptTarget.Latest, true)
  const alias = file.statements[0]
  if (!alias || !ts.isTypeAliasDeclaration(alias)) throw new Error('Expected type alias')
  const targets = new Map<ts.Identifier, string>()
  function visit(node: ts.Node): void {
    if (ts.isIdentifier(node) && node.getText().startsWith('\\')) targets.set(node, 'selected')
    ts.forEachChild(node, visit)
  }
  visit(alias)
  const print = createSourcePrinter()
  const { text, spans } = print(['🔍 ', alias.type, ' | ', alias.name], targets)
  const plain = ts.createPrinter({ removeComments: true, newLine: ts.NewLineKind.LineFeed })
  expect(text).toBe(`🔍 ${plain.printNode(ts.EmitHint.Unspecified, alias.type, file)} | Value`)
  const start = text.indexOf('\\')
  expect(spans).toEqual([{ start, end: start + '\\u0056alue'.length, target: 'selected' }])
  expect(print([alias.type], new Map()).spans).toEqual([])
})
