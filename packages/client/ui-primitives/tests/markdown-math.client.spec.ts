import type { Nodes } from 'mdast'
import { describe, expect, it } from 'vitest'
import type {} from '../src/client/markdown/math.ts'
import { parseGfmWithMath } from '../src/client/markdown/parse.ts'

/** Every math node of the settled parse in document order, as `[type, value]`. */
function formulas(source: string): [string, string][] {
  const found: [string, string][] = []
  const visit = (node: Nodes): void => {
    if (node.type === 'math' || node.type === 'inlineMath') found.push([node.type, node.value])
    if ('children' in node) node.children.forEach(visit)
  }
  visit(parseGfmWithMath(source))
  return found
}

/** The top-level block types of the settled parse. */
function blocks(source: string): string[] {
  return parseGfmWithMath(source).children.map(node => node.type)
}

describe('display math where a paragraph could start', () => {
  it.each([
    ['$$x$$', ['x']],
    ['\\[x\\]', ['x']],
    ['$$ x = 1 $$  ', [' x = 1 ']],
    ['  $$x$$', ['x']],
    // The formula runs to the next closing delimiter, wherever the delimiters sit on their lines.
    ['$$\nabc\n$$', ['\nabc\n']],
    ['\\[\ny\n\\]', ['\ny\n']],
    ['$$abc\ndef$$', ['abc\ndef']],
    ['$$\n\\begin{aligned}a\\end{aligned}$$', ['\n\\begin{aligned}a\\end{aligned}']],
    ['  $$\n    a\n\tb\n      $$', ['\n    a\n\tb\n      ']],
    // Blank lines and hard breaks are formula text, as in a code fence.
    ['$$\na\n\n\nb\n$$', ['\na\n\n\nb\n']],
    ['\\[\na\n\nb\n\\]', ['\na\n\nb\n']],
    ['$$a  \nb\\\nc$$', ['a  \nb\\\nc']],
    // Markdown markers are formula text.
    ['$$\nf(x) = a\n+ b\n- c\n> d\n1. e\n$$', ['\nf(x) = a\n+ b\n- c\n> d\n1. e\n']],
    ['$$`1`$$', ['`1`']],
    ['$$a*b*c$$', ['a*b*c']],
    // A backslash keeps the next character from closing the formula, and one dollar is formula text.
    ['$$100\\$$$', ['100\\$']],
    ['\\[b\\\\\\]', ['b\\\\']],
    ['$$\n\\text{costs $5 or \\$$}\n$$', ['\n\\text{costs $5 or \\$$}\n']],
    ['\\[\na \\\\[2pt] b \\\\\nc\n\\]', ['\na \\\\[2pt] b \\\\\nc\n']],
  ])('reads %j as one formula', (source, values) => {
    expect(formulas(source)).toEqual(values.map(value => ['math', value]))
    expect(blocks(source)).toEqual(['math'])
  })

  it('is inline math instead when text follows the closing delimiter on its line', () => {
    for (const source of ['$$x$$ is the variable\nwe solve for', '$$\nx\n$$ tail', '$$\nx\ny\n$$ tail\n\n- item']) {
      expect(blocks(source)[0]).toBe('paragraph')
      expect(formulas(source).map(([type]) => type)).toEqual(['inlineMath'])
    }
    expect(formulas('$$a$$ and $$b$$')).toEqual([['inlineMath', 'a'], ['inlineMath', 'b']])
    expect(formulas('$$ 1 $$ $$ 2 $$')).toEqual([['inlineMath', ' 1 '], ['inlineMath', ' 2 ']])
    expect(formulas('$$ 1 $$ $$ 2')).toEqual([['inlineMath', ' 1 ']])
    // No paragraph holds a hard break or a blank line inside a formula, and brackets have no inline form.
    expect(formulas('$$a  \nb$$ tail')).toEqual([])
    expect(formulas('$$a\n\nb$$ tail')).toEqual([])
    expect(formulas('\\[1\\] Smith et al.\n\\[2\\] Jones')).toEqual([])
  })

  it('leaves the lines to the rest of the grammar when text follows its first closing delimiter', () => {
    expect(blocks('$$\nx\n- y\n$$ tail')).toEqual(['paragraph', 'list'])
    expect(blocks('\\[\na\n- b\n\\] tail')).toEqual(['paragraph', 'list'])
    const source = '$$\nx = 1\n\n- a\n- b\n\n> q\n\nThe result is $$y$$ here.'
    expect(blocks(source)).toEqual(['paragraph', 'list', 'blockquote', 'paragraph'])
    expect(formulas(source)).toEqual([['inlineMath', 'y']])
  })

  it('starts directly after another block', () => {
    expect(blocks('---\n$$x$$')).toEqual(['thematicBreak', 'math'])
    expect(blocks('# Title\n$$\nx\n$$')).toEqual(['heading', 'math'])
    expect(blocks('```\ncode\n```\n$$\ny\n$$')).toEqual(['code', 'math'])
    expect(blocks('$$x$$\n$$y$$\nprose')).toEqual(['math', 'math', 'paragraph'])
  })

  it('belongs to the block quote, list item, or footnote whose lines hold it', () => {
    expect(formulas('> $$\n> x\n>\n> y\n> $$')).toEqual([['math', '\nx\n\ny\n']])
    expect(blocks('> $$\n> x\n> $$\n\nafter')).toEqual(['blockquote', 'paragraph'])
    expect(formulas('- $$\n  x\n\n  y\n  $$\n- next $$b$$')).toEqual([['math', '\nx\n\ny\n'], ['inlineMath', 'b']])
    expect(blocks('1. step\n\n   $$\n   a\n   $$\n2. next')).toEqual(['list'])
    expect(formulas('[^1]: $$x\ny$$\n\nUse[^1].')).toEqual([['math', 'x\ny']])
  })

  it('takes a paragraph that continues lazily after its container as display math when it is whole', () => {
    expect(formulas('1. $$abc\ndef$$')).toEqual([['math', 'abc\ndef']])
    expect(formulas('> $$\n> 1\n$$')).toEqual([['math', '\n1\n']])
  })
})

describe('display math on a line of a paragraph or heading', () => {
  it('ends the paragraph when it starts a line and its closing delimiter ends a line', () => {
    const sources: [string, string][] = [
      ['abc\n$$1$$\ndef', '1'],
      ['abc\n  $$1$$  \ndef', '1'],
      ['abc\n\\[1\\]\ndef', '1'],
      ['abc\n$$\n1\n$$\ndef', '\n1\n'],
      ['abc\n$$ \n  1\n  $$  \ndef', ' \n  1\n  '],
      ['abc\n\\[\n1\n\\]\ndef', '\n1\n'],
      ['abc\n$$1\n$$\ndef', '1\n'],
      ['abc\n$$\n1$$\ndef', '\n1'],
      ['abc\r\n$$\r\n1\r\n$$\r\ndef', '\r\n1\r\n'],
      ['abc\r$$\r1\r$$\rdef', '\r1\r'],
    ]
    for (const [source, value] of sources) {
      expect(blocks(source)).toEqual(['paragraph', 'math', 'paragraph'])
      expect(formulas(source)).toEqual([['math', value]])
    }
    // Formula lines start no list or block quote.
    expect(formulas('we get:\n$$\na\n- b\n> c\n$$')).toEqual([['math', '\na\n- b\n> c\n']])
    expect(formulas('we get:\n$$\na\n>\nb\n$$')).toEqual([['math', '\na\n>\nb\n']])
    // A marker of a nested block quote belongs to the formula.
    expect(formulas('> text\n> $$\n> a\n> > b\n> $$')).toEqual([['math', '\na\n> b\n']])
    expect(formulas('> text\n> $$\n> 1\n> $$\n> more')).toEqual([['math', '\n1\n']])
    expect(formulas('- a\n  $$\n  x\n  $$\n  b')).toEqual([['math', '\nx\n']])
  })

  it('counts only a marker of the own block quote of the formula as blank', () => {
    for (const source of ['abc\n$$\n1\n>\n2\n$$', 'abc\n\\[\n1\n>\n2\n\\]', 'abc\n$$\n1\n>\n2\n$$\ndef']) {
      expect(blocks(source).slice(0, 2)).toEqual(['paragraph', 'math'])
      expect(formulas(source)).toEqual([['math', '\n1\n>\n2\n']])
    }
    expect(formulas('- a\n  $$\n  x\n  >\n  y\n  $$')).toEqual([['math', '\nx\n>\ny\n']])
    // Inside a block quote, its own blank line still ends the paragraph.
    expect(formulas('> text\n> $$\n> a\n>\n> b\n> $$')).toEqual([])
    expect(formulas('> > text\n> > $$\n> > a\n> >\n> > b\n> > $$')).toEqual([])
  })

  it('stays inline math when text precedes it on its first line or follows it on its last', () => {
    const sources: [string, string][] = [
      ['abc\n$$1\n2\n$$ tail', '1\n2\n'],
      ['abc\n$$1\n2$$ tail', '1\n2'],
      ['abc\nsee $$1\n2$$', '1\n2'],
      ['abc\nsee $$\n1\n2\n$$', '\n1\n2\n'],
    ]
    for (const [source, value] of sources) {
      expect(blocks(source)).toEqual(['paragraph'])
      expect(formulas(source)).toEqual([['inlineMath', value]])
    }
    expect(formulas('abc\n$$1$$ and $$2$$\ndef')).toEqual([['inlineMath', '1'], ['inlineMath', '2']])
    // Brackets have no inline form.
    expect(formulas('abc\n\\[\n1\n\\] tail')).toEqual([])
  })
  it('holds no blank line, and leaves the lines after a failed attempt to the rest of the grammar', () => {
    expect(formulas('text\n$$\na\n\nb\n$$')).toEqual([])
    expect(blocks('text\n$$\na\n- b\n\nmore $$x$$')).toEqual(['paragraph', 'list', 'paragraph'])
    expect(blocks('text\r\n$$\r\na\\\r\n- b\r\n\r\n$$')).toEqual(['paragraph', 'list', 'paragraph'])
    expect(formulas('> text\n> $$\n> a\n>\n> b\n> $$')).toEqual([])
    expect(formulas('> > text\n> > $$\n> > a\n> >\n> > b\n> > $$')).toEqual([])
    expect(formulas('- a\n  $$\n  x\n  >\n  y\n  $$')).toEqual([['math', '\nx\n>\ny\n']])
    expect(parseGfmWithMath('> text\n> $$\n> a\n> - b\n>\n> c\n> $$').children).toMatchObject([
      { type: 'blockquote', children: [{ type: 'paragraph' }, { type: 'list' }, { type: 'paragraph' }] },
    ])
  })
  it('is the whole content of a heading, and inline math in a table cell', () => {
    expect(parseGfmWithMath('## $$abc$$').children).toMatchObject([
      { type: 'heading', children: [{ type: 'math', value: 'abc' }] },
    ])
    expect(formulas('## Energy $$E$$')).toEqual([['inlineMath', 'E']])
    expect(formulas('## $x$\n\n#\n\n$y$')).toEqual([['inlineMath', 'x'], ['inlineMath', 'y']])
    expect(formulas('| $$x$$ |\n| --- |')).toEqual([['inlineMath', 'x']])
  })
})

describe('display math whose delimiters each have a line to themselves', () => {
  /** The settled parse as nested node types, with the value of each formula. */
  function outline(node: Nodes): string {
    if (node.type === 'math' || node.type === 'inlineMath') return `${node.type}:${JSON.stringify(node.value)}`
    return 'children' in node ? `${node.type}(${node.children.map(outline).join(', ')})` : node.type
  }

  it.each([
    // The lines only lazily continue the list item or block quote of the paragraph that the formula ends.
    ['- bullet\n\\[\nx\n\\]', 'root(list(listItem(paragraph(text), math:"\\nx\\n")))'],
    ['- bullet\n$$\nx\n$$', 'root(list(listItem(paragraph(text), math:"\\nx\\n")))'],
    ['1. step\n  \\[  \nx\n   \\]  \n2. next', 'root(list(listItem(paragraph(text), math:"  \\nx\\n"), listItem(paragraph(text))))'],
    ['- a\n  - b\n\\[\nx\ny\n\\]', 'root(list(listItem(paragraph(text), list(listItem(paragraph(text), math:"\\nx\\ny\\n")))))'],
    ['> quote\n\\[\nx\n\\]', 'root(blockquote(paragraph(text), math:"\\nx\\n"))'],
    // The opening delimiter continues its container, and later lines do not.
    ['- bullet\n  \\[\nx\n\\]', 'root(list(listItem(paragraph(text), math:"\\nx\\n")))'],
    ['> quote\n> $$\n> x\n$$', 'root(blockquote(paragraph(text), math:"\\nx\\n"))'],
    ['> $$\n> x\n$$', 'root(blockquote(math:"\\nx\\n"))'],
    // The opening delimiter follows the marker of its list item on that line.
    ['- \\[\nx\n\\]', 'root(list(listItem(math:"\\nx\\n")))'],
    ['1) $$\nx\n$$\n2) next', 'root(list(listItem(math:"\\nx\\n"), listItem(paragraph(text))))'],
    ['- - \\[\nx\n\\]', 'root(list(listItem(list(listItem(math:"\\nx\\n")))))'],
    ['> - \\[\n> x\n> \\]', 'root(blockquote(list(listItem(math:"\\nx\\n"))))'],
    // The line after the formula starts a paragraph outside the container.
    ['- bullet\n\\[\nx\n\\]\nafter', 'root(list(listItem(paragraph(text), math:"\\nx\\n")), paragraph(text))'],
  ])('reads %j across lines that lazily continue a container', (source, tree) => {
    expect(outline(parseGfmWithMath(source))).toBe(tree)
  })

  it.each([
    // Text shares the line of a delimiter.
    '- bullet\n\\[ x\ny\n\\]',
    '- \\[ x\ny\n\\]',
    '- bullet\n\\[\nx \\] y\n\\]',
    '- bullet\n\\[\nx\ny \\]',
    '- a \\[\nx\n\\]',
    // A blank line, a second opening bracket, or a longer dollar run comes before the closing delimiter.
    '- bullet\n\\[\nx\n\ny\n\\]',
    '- bullet\n\\[\nx\n\\[',
    '- bullet\n$$\nx\n$$$\ny\n$$',
    // KaTeX cannot parse the formula.
    '- bullet\n\\[\n\\frac{\n\\]',
  ])('leaves %j as plain text', (source) => {
    expect(formulas(source)).toEqual([])
  })

  it('leaves `$$…$$` that shares a line with text to inline math', () => {
    expect(formulas('- bullet\n$$\nx $$\ny\n$$')).toEqual([['inlineMath', '\nx ']])
    expect(formulas('- bullet\n$$\nx\n$$ tail')).toEqual([['inlineMath', '\nx\n']])
    expect(formulas('- bullet\n$$x\ny\n$$')).toEqual([['inlineMath', 'x\ny\n']])
  })

  it('ends at a line that starts a list item or block quote outside the formula', () => {
    expect(outline(parseGfmWithMath('- bullet\n$$\n- b\n$$'))).toBe('root(list(listItem(paragraph(text)), listItem(paragraph(text))))')
  })
})
describe('display math without a closing delimiter', () => {
  it.each([
    // No closing delimiter up to the end of the document.
    '$$',
    '$$\nabc',
    '$$abc\\$$',
    '\\[x',
    '\\[\nx\n\n- a',
    // The enclosing block quote or list item ends first.
    '> $$\n> 1\n\nend of quote',
    '- $$\n  y\n\nnot indented',
    // A hard break in a paragraph that continues lazily after its container.
    '1. $$abc  \ndef$$',
    // A longer dollar run, or a second opening bracket, comes first.
    '$$a $$$ b',
    '\\[a \\[b',
    // No formula between the delimiters.
    '$$\n$$',
    '\\[ \\]',
  ])('leaves %j as plain text', (source) => {
    expect(formulas(source)).toEqual([])
  })

  it('leaves the lines after the opening delimiter to the rest of the grammar', () => {
    const source = '$$\nx = 1\n\n- a\n- b\n\n> q\n\n# h\n\n| a |\n| - |\n\n```\ncode\n```'
    expect(blocks(source)).toEqual(['paragraph', 'list', 'blockquote', 'heading', 'table', 'code'])
    expect(formulas(source)).toEqual([])
  })

  it('still reads inline math later in the paragraph', () => {
    expect(formulas('$$a $$$ b $$ c $$ and $d$')).toEqual([['inlineMath', ' c '], ['inlineMath', 'd']])
    expect(formulas('$$x$$\n\n$$ 2')).toEqual([['math', 'x']])
  })

  it('keeps list and quote markers as text on the lines it read inside a block quote or list item', () => {
    const source = '> $$\n> - a\n\n$$\ny\n$$'
    expect(parseGfmWithMath(source).children).toMatchObject([
      { type: 'blockquote', children: [{ type: 'paragraph' }] },
      { type: 'math', value: '\ny\n' },
    ])
  })

  it.each([
    // Three or more dollars open nothing.
    '$$$x$$$',
    '$$$\nx\n$$$',
    // Indented code.
    '    $$x$$',
    // Inline math without a closing delimiter is plain text.
    'text $$ unclosed',
    '## $$abc\ndef$$',
    '| $$ | $$ |\n| --- | --- |',
    '$$ | a\n| --- | --- |',
  ])('leaves %j as plain text', (source) => {
    expect(formulas(source)).toEqual([])
  })
})

describe('inline math', () => {
  it.each([
    ['text $$x$$ text', ['x']],
    ['text $$ x $$ text', [' x ']],
    ['us$$x$$', ['x']],
    ['a \\(x\\) b', ['x']],
    ['\\(\\alpha \\, \\beta\\)', ['\\alpha \\, \\beta']],
    // Line endings that are not hard breaks are formula text.
    ['a $$x\ny$$ b', ['x\ny']],
    ['a \\(x\ny\\) b', ['x\ny']],
    ['a $x\ny$ b', ['x\ny']],
    ['a $$x \\\\\ny$$ b', ['x \\\\\ny']],
    ['> a $$x\n> y$$ b', ['x\ny']],
    // Markdown markers inside the delimiters are formula text.
    ['text $$`1`$$ text', ['`1`']],
    ['a $$x*y*z$$ and \\({}_a b_{} + [c](d)\\)', ['x*y*z', '{}_a b_{} + [c](d)']],
    // A backslash keeps the next character from closing the formula, and one dollar in `$$…$$` is formula text.
    ['a $$100\\$$$ b', ['100\\$']],
    ['\\(a\\\\\\)', ['a\\\\']],
    ['\\\\\\(x\\)', ['x']],
    ['a $$\\text{x$y$}$$ b', ['\\text{x$y$}']],
    // Inline math nests in other inline and block constructs.
    ['**$$x$$** and [$y$](https://example.com)', ['x', 'y']],
    ['# Title $x$', ['x']],
    ['| $a$ | \\(b\\) |\n| --- | --- |\n| $$c$$ | d |', ['a', 'b', 'c']],
    // A longer run ends an attempt, and a later run of the same length opens its own.
    ['$ 1 $$ 2 $$ 3 $', [' 2 ']],
    ['a \\(x \\(y\\) z', ['y']],
  ])('reads the formulas of %j', (source, values) => {
    expect(formulas(source)).toEqual(values.map(value => ['inlineMath', value]))
  })

  it.each([
    // A hard break: two or more spaces, or an unescaped backslash, before the line ending.
    'a $$x  \ny$$ b',
    'a $$x\\\ny$$ b',
    'a \\(x  \ny\\) b',
    'a \\(x\\\ny\\) b',
    'a $x  \ny$ b',
    'a $x\\\ny$ b',
    // No formula between the delimiters.
    'a $$$$ b',
    'a $$ $$ b',
    'a $$\n$$ b',
    'a \\(\\) b',
    'a \\( \\) b',
    // No closing delimiter in the paragraph.
    'a $$x',
    'a $$x\n\ny$$',
    'a \\(x',
    'a \\(x\\\\)',
    'a \\(x\\',
    // Three or more dollars open nothing, and a longer run than the opening one ends the attempt.
    'a $$$x$$$ b',
    'a $$x$$$ b',
    'a $x$$y$ b',
    // An escaped backslash before the parenthesis, a bracket escape within a line, and other escapes.
    '\\\\(x\\)',
    'see \\[1\\] and \\[2\\]',
    '\\*not math\\*',
  ])('leaves %j as plain text', (source) => {
    expect(formulas(source)).toEqual([])
  })
})

describe('single-dollar inline math', () => {
  it.each([
    ['Einstein wrote $E = mc^2$.', ['E = mc^2']],
    ['$x$', ['x']],
    ['中文$x^2$中文', ['x^2']],
    ['($x$), "$y$", $z$: and the $n$-th', ['x', 'y', 'z', 'n']],
    ['**$x$** and $a*b*c$ and ${}_a b_{}$', ['x', 'a*b*c', '{}_a b_{}']],
    ['$a$ and $b$', ['a', 'b']],
    // Whitespace inside the delimiters is allowed.
    ['$ x $ and $y $ and $ z$', [' x ', 'y ', ' z']],
    // A backslash keeps the next character from closing the formula, including before its space.
    ['$a\\$b$', ['a\\$b']],
    ['$a\\ $', ['a\\ ']],
    // A backtick is formula text.
    ['a $`1`$ b', ['`1`']],
    // An escaped dollar is text and opens nothing.
    ['\\$5 and $x$', ['x']],
    ['\\$$x$', ['x']],
    // A backslash that ends the line after the closing `$` is a hard break.
    ['$x$\\\nnext', ['x']],
    // A formula after an amount: the backslash that follows the amount's `$` keeps it from closing.
    ['Price is $5. Let $\\alpha$ be the rate.', ['\\alpha']],
    ['cost $5, so $\\frac{1}{2}$', ['\\frac{1}{2}']],
  ])('reads the formulas of %j', (source, values) => {
    expect(formulas(source)).toEqual(values.map(value => ['inlineMath', value]))
  })

  it.each([
    // Amounts: a digit follows the first closing candidate.
    '$1-$2 dollars',
    'cost $5 and $10 total',
    '预算 $2400，已用 $135。',
    '先充 ≥$5 才有余额……$300 welcome credit',
    '($100)/($200)',
    // Amounts: a letter or digit precedes the opening candidate.
    'us$14 and us$15',
    'US$ 12,60/mês ... US$ 18',
    'R$100 and R$200',
    '10$, 20$',
    // Shell variables: a letter follows the first closing candidate.
    '$HOME/bin:$PATH',
    'the $i$th item',
    // Code spans: a backtick precedes the opening candidate or follows the first closing candidate.
    'costs $20 for the regex `^a$` here',
    'a `b`$x$ c',
    // The first closing candidate decides: its failure leaves the opening `$` as text.
    '$123$4$',
    // No closing dollar in the paragraph.
    'a $x',
    'a $x\\$',
    'a $x\n\ny$',
  ])('leaves %j as plain text', (source) => {
    expect(formulas(source)).toEqual([])
  })
})

describe('a formula that KaTeX cannot parse', () => {
  it('leaves display math as text, and the lines after its opening delimiter to the rest of the grammar', () => {
    const source = '$$\n\\frac{\n$$\n\n- a\n\n> q'
    expect(blocks(source)).toEqual(['paragraph', 'list', 'blockquote'])
    expect(formulas(source)).toEqual([])
    expect(formulas('\\[\n\\frac{\n\\]')).toEqual([])
    expect(formulas('text\n$$\na # b\n$$\nmore')).toEqual([])
    expect(formulas('> $$\n> \\frac{\n> $$')).toEqual([])
  })

  it('checks display math in a block quote without the quote markers of its lines', () => {
    // The formula follows a list in its block quote, so it is not the whole content of a paragraph.
    expect(formulas('> - a\n>\n> $$\n> \\hspace\n> {1em}\n>\n> b\n> $$')).toEqual([['math', '\n\\hspace\n{1em}\n\nb\n']])
    expect(formulas('> > $$\r\n> > \\hspace\r\n>> {1em}\r\n> >\r\n> > $$')).toEqual([['math', '\r\n\\hspace\r\n{1em}\r\n\r\n']])
    // A `>` after the markers of the formula's own block quotes is formula text.
    expect(formulas('- > $$\n  > a > b\n  >\n  > $$')).toEqual([['math', '\na > b\n\n']])
  })

  it.each([
    ['- > \\[\n  > \\hspace\n  > {1em}\n  > \\]', 'root(list(listItem(blockquote(math))))'],
    ['1. > \\[\n   > \\begin{array}{c}\n   > \\hline\n   > a\n   > \\end{array}\n   > \\]', 'root(list(listItem(blockquote(math))))'],
    ['> - > \\[\n>   > \\hspace\n>   > {1em}\n>   > \\]', 'root(blockquote(list(listItem(blockquote(math)))))'],
    ['[^1]: > \\[\n    > \\hspace\n    > {1em}\n    > \\]', 'root(footnoteDefinition(blockquote(math)))'],
  ])('counts the block quotes of %j after the markers of its list items and footnote', (source, tree) => {
    const outline = (node: Nodes): string =>
      'children' in node ? `${node.type}(${node.children.map(outline).join(', ')})` : node.type
    expect(outline(parseGfmWithMath(source))).toBe(tree)
  })

  it('leaves inline math as text', () => {
    for (const source of ['a $\\frac{$ b', 'a $$\\frac{$$ b', 'a \\(\\frac{\\) b', 'a $x_y_z$ b', '## $$a & b$$']) {
      expect(formulas(source)).toEqual([])
    }
  })

  it('lets the closing delimiter of that formula open another', () => {
    expect(blocks('$$\n\\frac{\n$$\nx\n$$')).toEqual(['paragraph', 'math'])
    expect(formulas('$$\n\\frac{\n$$\nx\n$$')).toEqual([['math', '\nx\n']])
    expect(formulas('a $$\\frac{$$ x $$ b')).toEqual([['inlineMath', ' x ']])
    expect(formulas('a $\\frac{$ x $ b')).toEqual([['inlineMath', ' x ']])
  })

  it('leaves the lines of a block quote to the grammar, which re-parses them as Markdown', () => {
    expect(parseGfmWithMath('> $$\n> \\frac{\n> - a\n> > b\n> $$').children).toMatchObject([
      { type: 'blockquote', children: [{ type: 'paragraph' }, { type: 'list' }, { type: 'blockquote' }] },
    ])
  })

  it('keeps the paragraph of a block quote whose closing delimiter lies outside it', () => {
    // The formula parses, so the attempt fails only at the end of the container, after it read these lines.
    expect(parseGfmWithMath('> $$\n> - a\n> > b\n\n$$\ny\n$$').children).toMatchObject([
      { type: 'blockquote', children: [{ type: 'paragraph', children: [{ value: '$$\n- a\n> b' }] }] },
      { type: 'math', value: '\ny\n' },
    ])
  })

  it('parses commands that KaTeX accepts only in display math there, and not in inline math', () => {
    expect(formulas('$$\nx \\tag{1}\n$$')).toEqual([['math', '\nx \\tag{1}\n']])
    expect(formulas('a $$x \\tag{1}$$ b')).toEqual([])
  })
})

describe('math among other Markdown', () => {
  it('leaves delimiters inside code spans and fences as code', () => {
    expect(formulas('a `$x$` and `$$y$$` b')).toEqual([])
    expect(formulas('```tex\n$$\nx\n$$\n\\[y\\]\n```')).toEqual([])
  })

  it('reads a byte order mark and CRLF line endings', () => {
    expect(formulas('\uFEFF$$\r\nx\r\n$$\r\n\r\n$$\r\ny')).toEqual([['math', '\r\nx\r\n']])
    expect(blocks('\uFEFF$$\r\nx\r\n$$ tail\r\n\r\n- a')).toEqual(['paragraph', 'list'])
  })

  it('bounds parsing work for repeated unclosed openers', () => {
    const openers = ['$x ', '$$x$$$ ', '$$$\n', '- $$\n  x\n\n', '> $$\n> x\n\n', 'text\n$$\nx\n\n', '\\(x ', '\\[\nx\n\n']
    openers.push('- a\n$$\nx\n\n', '- a\n\\[\nx\n\\[\n')
    openers.push('$\\frac{$ x ', '$$\\frac{$$ ', '$$\n\\frac{\n$$\n\n', '\\(\\frac{\\) ')
    for (const opener of openers) {
      const startedAt = performance.now()
      expect(formulas(opener.repeat(6_400))).toEqual([])
      expect(performance.now() - startedAt).toBeLessThan(3_000)
    }
    // The bound is per opener; coverage instrumentation takes the whole loop past the default test timeout.
  }, 30_000)
})
