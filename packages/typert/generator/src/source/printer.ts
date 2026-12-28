/** Print authored syntax without confusing source offsets with positions after formatting. */
import ts from 'typescript'

type Targets = Pick<ReadonlyMap<ts.Identifier, string>, 'get'>
type Span = { start: number; end: number; target: string }
type SourcePrinter = (parts: readonly (string | ts.Node)[], identifiers: Targets) => { text: string; spans: Span[] }

/**
 * Create a printer for a synchronous source reader. The public TypeScript printer exposes
 * node substitution but not the writer position. Substitute only selected identifiers and
 * restore their original spelling in emission order, after whitespace and comments change.
 * @returns a printer that maps selected identifiers to UTF-16 ranges in the combined text.
 */
export function createSourcePrinter(): SourcePrinter {
  const tokens: { node: ts.Identifier; target: string }[] = []
  let selected: Targets
  let marker: string
  const printer = ts.createPrinter({ removeComments: true, newLine: ts.NewLineKind.LineFeed }, {
    substituteNode(_hint, node) {
      if (!ts.isIdentifier(node)) return node
      const target = selected.get(node)
      if (target === undefined) return node
      tokens.push({ node, target })
      return ts.factory.createIdentifier(marker)
    },
  })
  return (parts, identifiers) => {
    selected = identifiers
    let text = ''
    const spans: Span[] = []
    for (const part of parts) {
      if (typeof part === 'string') { text += part; continue }
      // A string literal can contain raw NULs. Choose a delimiter absent from this syntax.
      marker = '\0'
      const source = part.getText()
      while (source.includes(marker)) marker += marker
      tokens.length = 0
      const printed = printer.printNode(ts.EmitHint.Unspecified, part, part.getSourceFile()).trim()
      let cursor = 0
      for (const { node, target } of tokens) {
        const index = printed.indexOf(marker, cursor)
        text += printed.slice(cursor, index)
        const start = text.length
        text += node.getText()
        spans.push({ start, end: text.length, target })
        cursor = index + marker.length
      }
      text += printed.slice(cursor)
    }
    return { text, spans }
  }
}
