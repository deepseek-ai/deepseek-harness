/** Read-only review of long TypeScript comments in application and package source. */
import { existsSync, readFileSync } from 'node:fs'
import { posix, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import ts from 'typescript'
import { listInventorySources } from './baseline-inventory.ts'

const root = resolve(import.meta.dirname, '..')

interface Finding {
  file: string
  line: number
  endLine: number
  lines: number
  docs: string[]
  comment: string
}

function documentPaths(file: string, comment: string): string[] {
  const paths = new Set<string>()
  for (const [ref] of comment.matchAll(/[\w./-]+\.md\b/gu)) {
    if (ref.startsWith('/')) continue
    for (const path of [posix.join(posix.dirname(file), ref), posix.normalize(ref)]) {
      if (path.startsWith('../') || !existsSync(resolve(root, path))) continue
      paths.add(path)
      break
    }
  }
  return [...paths]
}

/** Visit token trivia once, including comments after the final statement. */
function commentBlocks(source: ts.SourceFile): ts.TextRange[] {
  const blocks: ts.TextRange[] = []
  let previous: ts.CommentRange | undefined
  function collect(range: ts.CommentRange): void {
    if (previous?.kind === ts.SyntaxKind.SingleLineCommentTrivia && range.kind === previous.kind
      && /^\r?\n[ \t]*$/u.test(source.text.slice(previous.end, range.pos))) {
      previous.end = range.end
      return
    }
    blocks.push(range)
    previous = range
  }
  function visit(node: ts.Node): void {
    if (ts.isJSDoc(node) || ts.isJsxText(node)) return
    if (!ts.isToken(node)) {
      node.getChildren(source).forEach(visit)
      return
    }
    if (node.pos > 0) ts.getTrailingCommentRanges(source.text, node.pos)?.forEach(collect)
    ts.getLeadingCommentRanges(source.text, node.pos)?.forEach(collect)
  }
  visit(source)
  return blocks
}

/**
 * Count nonempty body lines, excluding delimiters and lines beginning with a JSDoc tag.
 * @param file - repository-relative TypeScript or TSX path.
 * @param text - source text from the working tree.
 * @param minimum - inclusive line threshold.
 * @returns candidates in source order with one-based positions and existing Markdown references.
 */
export function scanComments(file: string, text: string, minimum: number): Finding[] {
  if (/^\s*\/\*\*?\s*\*?\s*generated (?:by|from)\b/iu.test(text) || file.endsWith('.generated.ts')) return []
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest)
  const findings: Finding[] = []
  for (const { pos, end } of commentBlocks(source)) {
    const comment = text.slice(pos, end)
    const body = comment.replace(/^\/\*+|\*+\/$/gu, '')
    const lines = body.split(/\r?\n/u).filter((line) => {
      const content = line.trim().replace(/^(?:\/\/\/?|\*)\s*/u, '')
      return content !== '' && !content.startsWith('@')
    }).length
    if (lines < minimum) continue
    findings.push({
      file,
      line: source.getLineAndCharacterOfPosition(pos).line + 1,
      endLine: source.getLineAndCharacterOfPosition(end).line + 1,
      lines,
      docs: documentPaths(file, comment),
      comment,
    })
  }
  return findings
}

if (import.meta.main) {
  const { values } = parseArgs({ options: {
    'min-lines': { type: 'string', default: '8' },
    'linked-only': { type: 'boolean' },
    json: { type: 'boolean' },
  } })
  const minimum = Number(values['min-lines'])
  if (!Number.isSafeInteger(minimum) || minimum < 1) throw new Error('--min-lines requires a positive integer')
  const files = listInventorySources(root, 'scan-long-comments')
    .filter(file => /^(?:packages\/[^/]+\/[^/]+|apps\/[^/]+)\/src\/.*\.tsx?$/u.test(file))
  if (!files.length) throw new Error('No application or package TypeScript sources found')
  const findings = files.flatMap(file => scanComments(file, readFileSync(resolve(root, file), 'utf8'), minimum))
    .filter(item => !values['linked-only'] || item.docs.length > 0)
    .sort((a, b) => b.lines - a.lines)
  if (values.json) {
    console.log(JSON.stringify(findings, null, 2))
  } else {
    for (const item of findings) {
      const preview = item.comment.replace(/^[\s/*]+/u, '').split('\n')[0]
      console.log(`${item.file}:${item.line}-${item.endLine}  (${item.lines} lines)  ${preview}`)
      for (const path of item.docs) {
        const label = path.startsWith('.agents/notes/archived/') ? ' (archived)' : ''
        console.log(`  → ${path}${label}`)
      }
    }
    console.error(`${findings.length} comments across ${new Set(findings.map(item => item.file)).size} files`)
  }
}
