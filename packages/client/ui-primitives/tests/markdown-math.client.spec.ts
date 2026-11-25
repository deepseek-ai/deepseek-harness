import type { Nodes } from 'mdast'
import { describe, expect, it } from 'vitest'
import type {} from '../src/client/markdown/math.ts'
import { parseGfmWithMath } from '../src/client/markdown/parse.ts'

/** Every math node of the settled parse in document order, as `[type, TeX source]`. */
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

describe('display math', () => {
  it.each([
    ['$$x$$', 'x'],
    [String.raw`\[x\]`, 'x'],
    ['$$ x = 1 $$  ', 'x = 1 '],
    ['  $$x$$', 'x'],
    // A backslash keeps the next character from closing the formula.
    [String.raw`$$100\$$$`, String.raw`100\$`],
    [String.raw`\[b\\\]`, String.raw`b\\`],
    // Markdown markers inside the delimiters stay TeX.
    ['$$`1`$$', '`1`'],
    ['$$a*b*c$$', 'a*b*c'],
  ])('reads %j as one formula on its own line', (source, value) => {
    expect(formulas(source)).toEqual([['math', value]])
  })

  it.each([
    ['$$\nabc\n$$', 'abc'],
    [String.raw`\[` + '\ny\n' + String.raw`\]`, 'y'],
    ['$$  \na\nb\n$$  ', 'a\nb'],
    // Leading whitespace of a formula line and of the closing line is not part of the formula.
    ['  $$\n    a\n\tb\n      $$', 'a\nb'],
    // Formula lines never start a list, a block quote, or a heading.
    ['$$\nf(x) = a\n+ b\n- c\n> d\n# e\n$$', 'f(x) = a\n+ b\n- c\n> d\n# e'],
    ['$$\n`1`\n$$', '`1`'],
    // Delimiters that share a line with other text are formula text.
    ['$$\na $$ b\n$$', 'a $$ b'],
    [String.raw`\[` + '\n' + String.raw`\[x\]` + '\n' + String.raw`\]`, String.raw`\[x\]`],
  ])('reads %j as one formula between delimiter lines', (source, value) => {
    expect(formulas(source)).toEqual([['math', value]])
    expect(blocks(source)).toEqual(['math'])
  })

  it('ends the paragraph before it and starts one after it without blank lines', () => {
    for (const source of ['intro:\n$$\nx\n$$\noutro', 'intro:\n$$x$$\noutro', 'intro:\n\\[\nx\n\\]\noutro', 'intro:\n\\[x\\]\noutro']) {
      expect(blocks(source)).toEqual(['paragraph', 'math', 'paragraph'])
      expect(formulas(source)).toEqual([['math', 'x']])
    }
  })

  it('belongs to the block quote or list item whose lines hold it', () => {
    expect(formulas('> $$\n> x\n> $$')).toEqual([['math', 'x']])
    expect(blocks('> $$\n> x\n> $$\n\nafter')).toEqual(['blockquote', 'paragraph'])
    expect(formulas('1. step\n   $$\n   a\n   $$\n2. next $$b$$')).toEqual([['math', 'a'], ['inlineMath', 'b']])
    expect(blocks('1. step\n   $$\n   a\n   $$\n2. next')).toEqual(['list'])
  })

  it.each([
    // The opening or the closing delimiter shares its line with the formula.
    '$$abc\ndef$$',
    '$$\nabc$$',
    '$$abc\n$$',
    '$$\na\n$$ trailing',
    // No formula between the delimiters.
    '$$\n$$',
    '$$$$',
    '$$ $$',
    String.raw`\[\]`,
    // No closing delimiter.
    '$$',
    '$$\n',
    '$$\nabc',
    '$$abc',
    String.raw`$$abc\$$`,
    '$$a\\',
    '$$a\\\nb$$',
    String.raw`\[x`,
    // More than two dollars, or a dollar that does not start the closing delimiter.
    '$$$x$$$',
    '$$x$$$',
    '$$a$b$$',
    // Text after the first closing bracket delimiter.
    String.raw`\[a \] b\]`,
    // A second opening delimiter before the closing one.
    String.raw`\[a \[b\] c\]`,
    String.raw`\[` + '\na\n' + String.raw`\[` + '\nb\n\n',
    // The closing line is outside the block quote or list item of the opening line.
    '> $$\n> x\n$$',
    '> $$\nx\n$$',
    '- $$\n  y\n$$',
  ])('leaves %j as text', (source) => {
    expect(formulas(source)).toEqual([])
  })

  it('reads a dollar formula that shares its line with text as inline math', () => {
    expect(formulas('$$x$$ trailing')).toEqual([['inlineMath', 'x']])
    expect(formulas('leading $$x$$')).toEqual([['inlineMath', 'x']])
  })

  it('leaves an opener without a closing line before the next blank line as text, and parses the Markdown after it', () => {
    const source = '$$\nx = 1\n\n- a\n- b\n\n> q\n\n# h\n\n$$\ny\n$$'
    expect(blocks(source)).toEqual(['paragraph', 'list', 'blockquote', 'heading', 'math'])
    expect(formulas(source)).toEqual([['math', 'y']])
  })

  it('keeps the lines an unclosed opener read as one paragraph', () => {
    expect(blocks('$$\nfoo\n- a\n> b\n\n- c')).toEqual(['paragraph', 'list'])
  })
})

describe('inline math', () => {
  it.each([
    ['text $$x$$ text', ['x']],
    ['$$a$$ and $$b$$', ['a', 'b']],
    ['text $$ x $$ text', [' x ']],
    ['us$$x$$', ['x']],
    [String.raw`a \(x\) b`, ['x']],
    [String.raw`\(\alpha \, \beta\)`, [String.raw`\alpha \, \beta`]],
    // Markdown markers inside the delimiters stay TeX.
    ['text $$`1`$$ text', ['`1`']],
    ['a $$x*y*z$$ and ' + String.raw`\(a_b_ + [c](d)\)`, ['x*y*z', 'a_b_ + [c](d)']],
    // A backslash keeps the next character from closing the formula.
    [String.raw`a $$100\$$$ b`, [String.raw`100\$`]],
    [String.raw`\(a\\\)`, [String.raw`a\\`]],
    [String.raw`\\\(x\)`, ['x']],
    // Inline math nests in other inline and block constructs.
    ['**$$x$$** and [$y$](https://example.com)', ['x', 'y']],
    ['# Title $x$', ['x']],
    ['| $a$ | ' + String.raw`\(b\)` + ' |\n| --- | --- |\n| $$c$$ | d |', ['a', 'b', 'c']],
  ])('reads the formulas of %j', (source, values) => {
    expect(formulas(source)).toEqual(values.map(value => ['inlineMath', value]))
  })

  it.each([
    // Inline math stays on one line.
    'a $$x\ny$$ b',
    'a ' + String.raw`\(x` + '\n' + String.raw`y\) b`,
    'a $x\ny$ b',
    // No formula between the delimiters.
    'a $$$$ b',
    'a $$ $$ b',
    'a ' + String.raw`\(\) b`,
    'a ' + String.raw`\( \) b`,
    // No closing delimiter.
    'a $$x',
    'a ' + String.raw`\(x`,
    'a ' + String.raw`\(x\\)`,
    'a \\(x\\',
    // More than two dollars, or a dollar that does not start the closing delimiter.
    'a $$$x$$$ b',
    'a $$x$$$ b',
    'a $$x$ y$$ b',
    '$$a$ b',
    // An escaped backslash before the parenthesis, a bracket escape within a line, and other escapes.
    String.raw`\\(x\)`,
    String.raw`see \[1\] and \[2\]`,
    String.raw`\*not math\*`,
  ])('leaves %j as text', (source) => {
    expect(formulas(source)).toEqual([])
  })

  it('leaves a second parenthesis opener to start its own formula', () => {
    expect(formulas(String.raw`a \(x \(y\) z`)).toEqual([['inlineMath', 'y']])
  })
})

describe('single-dollar inline math', () => {
  it.each([
    ['Einstein wrote $E = mc^2$.', ['E = mc^2']],
    ['$x$', ['x']],
    ['中文$x^2$中文', ['x^2']],
    ['($x$), "$y$", $z$: and the $n$-th', ['x', 'y', 'z', 'n']],
    ['**$x$** and $a*b*c$ and $a_b_c$', ['x', 'a*b*c', 'a_b_c']],
    ['$a$ and $b$', ['a', 'b']],
    // A backslash keeps the next character from closing the formula; a control space may precede the close.
    [String.raw`$a\$b$`, [String.raw`a\$b`]],
    [String.raw`$a\ $`, [String.raw`a\ `]],
    // An escaped dollar is text and opens nothing.
    [String.raw`\$5 and $x$`, ['x']],
  ])('reads the formulas of %j', (source, values) => {
    expect(formulas(source)).toEqual(values.map(value => ['inlineMath', value]))
  })

  it.each([
    // Amounts: the closing candidate follows whitespace or precedes a digit.
    '$1-$2 dollars',
    'cost $5 and $10 total',
    '预算 $2400，已用 $135。',
    '先充 ≥$5 才有余额……$300 welcome credit',
    '($100)/($200)',
    // Amounts: the opening candidate follows a letter or a digit.
    'us$14 and us$15',
    'US$ 12,60/mês ... US$ 18',
    'R$100 and R$200',
    '10$, 20$',
    // Shell variables: the closing candidate precedes a letter.
    '$HOME/bin:$PATH',
    'the $i$th item',
    // Whitespace inside the delimiters.
    '$ x $',
    '$x $',
    'a $\tx$',
    'a $\u3000x$',
    // No closing dollar on the line.
    'a $x',
    String.raw`a $x\$`,
    'a $x\\',
    'a $x\\\ny$',
    // A dollar directly before or after another dollar.
    '$x$$y$',
    String.raw`\$$x$`,
    // A backtick before the closing dollar: a later code span keeps its dollars.
    'a $`1`$ b',
    'costs $20. Use the regex `^abc$` to match',
  ])('leaves %j as text', (source) => {
    expect(formulas(source)).toEqual([])
  })
})

describe('math among other Markdown', () => {
  it('leaves delimiters inside code spans and fences as code', () => {
    expect(formulas('a `$x$` and `$$y$$` b')).toEqual([])
    expect(formulas('```tex\n$$\nx\n$$\n\\[y\\]\n```')).toEqual([])
    expect(formulas('    $$x$$')).toEqual([])
  })

  it('bounds parsing work for repeated unclosed openers', () => {
    const openers = ['$x ', '$$x$ ', '$$ x\n', '$$\nx\n\n', String.raw`\(x `, String.raw`\[` + '\nx\n']
    for (const opener of openers) {
      const startedAt = performance.now()
      expect(formulas(opener.repeat(6_400))).toEqual([])
      expect(performance.now() - startedAt).toBeLessThan(3_000)
    }
  })
})
