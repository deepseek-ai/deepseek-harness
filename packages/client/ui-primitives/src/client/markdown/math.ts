/**
 * TeX math grammar for settled Markdown: micromark constructs that tokenize math in the same pass as code
 * spans, emphasis, and lists, so Markdown markers inside a formula stay TeX, and the mdast compiler for their
 * tokens.
 *
 * Display math, written with `$$…$$` or `\[…\]`, starts a line and its closing delimiter ends a line:
 *
 * - where a paragraph could start, the formula runs to the next closing delimiter, across line endings and
 *   blank lines, like a code fence;
 * - inside a paragraph, which it ends, the formula holds no blank line.
 *
 * A formula that holds no blank line and whose delimiters each have a line to themselves also takes lines
 * that only lazily continue its block quote or list item.
 *
 * Inline math, written with `$…$`, `$$…$$`, or `\(…\)`, lies within one paragraph, heading, or table cell
 * and may span line endings that are not hard breaks. `$$…$$` that is not display math is inline math,
 * unless it is the whole content of its paragraph or heading, where it is display math.
 *
 * In every form a backslash keeps the next character from closing the formula, and a formula needs a
 * non-whitespace character. A run of dollars counts as a whole: only a run of exactly one or two dollars
 * opens a formula, a longer run than the opening one ends the attempt, and one dollar inside `$$…$$` is
 * formula text. Inside `\(…\)` and `\[…\]`, a second opening delimiter ends the attempt.
 *
 * An opening delimiter without its closing delimiter is text, and so is the opening delimiter of a formula
 * that KaTeX cannot parse: Markdown parsing continues after it, where the closing delimiter of that formula
 * may open another.
 */
import type { Literal, Nodes, Parent, Root } from 'mdast'
import type { CompileContext, Extension as FromMarkdownExtension } from 'mdast-util-from-markdown'
import { factorySpace } from 'micromark-factory-space'
import {
  asciiAlphanumeric,
  markdownLineEnding,
  markdownLineEndingOrSpace,
  unicodeWhitespace,
} from 'micromark-util-character'
import { codes, types } from 'micromark-util-symbol'
import type {
  Code,
  Construct,
  Effects,
  Extension,
  Point,
  Previous,
  State,
  Token,
  TokenizeContext,
  Tokenizer,
} from 'micromark-util-types'
import { texParses } from './katex.tsx'

/** Display math: a formula typeset as its own block. `value` is the TeX source without delimiters. */
export interface DisplayMath extends Literal {
  type: 'math'
}

/** Inline math: a formula typeset within a line of text. `value` is the TeX source without delimiters. */
export interface InlineMath extends Literal {
  type: 'inlineMath'
}

declare module 'mdast' {
  interface BlockContentMap {
    math: DisplayMath
  }
  interface PhrasingContentMap {
    inlineMath: InlineMath
    /** Display math is the only child of a heading whose whole content is `$$…$$`. */
    math: DisplayMath
  }
  interface RootContentMap {
    math: DisplayMath
    inlineMath: InlineMath
  }
}

declare module 'micromark-util-types' {
  interface TokenTypeMap {
    /** One display formula, delimiters included. */
    mathFlow: 'mathFlow'
    /** One inline formula, delimiters included. */
    mathText: 'mathText'
    /** An opening or closing delimiter. */
    mathDelimiter: 'mathDelimiter'
    /** Formula text within one line. */
    mathValue: 'mathValue'
  }
}

declare module 'mdast-util-from-markdown' {
  interface CompileData {
    /** Where the text of the formula being compiled starts: the end of its opening delimiter. */
    mathValueStart?: Point | undefined
  }
}

/** How a formula closes: with a run of exactly `dollars` dollar signs, or with a backslash before `close`. */
type Closer =
  | { readonly dollars: 1 | 2 }
  | { readonly open: NonNullable<Code>; readonly close: NonNullable<Code> }

const singleDollar: Closer = { dollars: 1 }
const doubleDollar: Closer = { dollars: 2 }
const parenthesis: Closer = { open: codes.leftParenthesis, close: codes.rightParenthesis }
const bracket: Closer = { open: codes.leftSquareBracket, close: codes.rightSquareBracket }

/**
 * What a formula does at a line ending: a state that consumes the line ending and continues with `next`, or
 * fails with `nok`. `hardBreak` tells whether Markdown reads the line ending as a hard break: after two or
 * more spaces, or after an unescaped backslash.
 */
type LineEnding = (hardBreak: boolean, next: State, nok: State) => State

/** Whether `code` is a space, a tab, a line ending, or other Unicode whitespace. */
function whitespace(code: Code): boolean {
  // micromark encodes tabs and line endings as negative codes, which `unicodeWhitespace` does not match.
  return markdownLineEndingOrSpace(code) || unicodeWhitespace(code)
}

/**
 * Whether `code` on the outer side of a `$` keeps that `$` from delimiting a formula: a letter or digit, as
 * in amounts and shell variables, a backtick, as at the edge of a code span, or a backslash, as at the start
 * of a TeX command that opens a later formula.
 */
function barsSingleDollar(code: Code): boolean {
  return asciiAlphanumeric(code) || code === codes.graveAccent || code === codes.backslash
}

/** Whether `source` ends a line or ends at `index`; `source` holds characters, not micromark codes. */
function endsLineAt(source: string, index: number): boolean {
  const code = source.charCodeAt(index)
  return Number.isNaN(code) || code === codes.lf || code === codes.cr
}

/** Whether only spaces and tabs lie between `index` and the end of its line in `source`. */
function endsLineAfter(source: string, index: number): boolean {
  let end = index
  while (source.charCodeAt(end) === codes.space || source.charCodeAt(end) === codes.ht) end++
  return endsLineAt(source, end)
}

/**
 * Tokenize formula text and the closing delimiter, starting after the opening delimiter. Fails at the end
 * of the content, where `lineEnding` fails, at a dollar run longer than the closing one, at a second
 * opening backslash delimiter, at a formula without a non-whitespace character, and where `parses` rejects
 * the formula that ends before the token of its closing delimiter.
 */
function formula(
  effects: Effects,
  closer: Closer,
  lineEnding: LineEnding,
  parses: (closing: Token) => boolean,
  ok: State,
  nok: State,
): State {
  const marker = 'dollars' in closer ? codes.dollarSign : codes.backslash
  let hasContent = false
  /** Spaces directly before the current position on this line. */
  let trailingSpaces = 0
  /** Whether an unescaped backslash sits directly before the current position. */
  let afterLoneBackslash = false
  /** The token of a marker sequence that may be the closing delimiter. */
  let candidate: Token
  let run = 0
  const afterMarker = 'dollars' in closer ? dollarRun(closer.dollars) : backslashPair(closer.open, closer.close)

  return next

  function next(code: Code): State | undefined {
    if (code === codes.eof) return nok(code)
    if (markdownLineEnding(code)) {
      const hardBreak = trailingSpaces > 1 || afterLoneBackslash
      trailingSpaces = 0
      afterLoneBackslash = false
      return lineEnding(hardBreak, next, nok)(code)
    }
    if (code === marker) {
      candidate = effects.enter('mathDelimiter')
      effects.consume(code)
      run = 1
      return afterMarker
    }
    effects.enter('mathValue')
    return value(code)
  }

  function value(code: Code): State | undefined {
    if (code === codes.eof || markdownLineEnding(code) || code === marker) {
      effects.exit('mathValue')
      return next(code)
    }
    effects.consume(code)
    trailingSpaces = code === codes.space ? trailingSpaces + 1 : 0
    if (code === codes.backslash) {
      afterLoneBackslash = true
      return escaped
    }
    if (!whitespace(code)) hasContent = true
    return value
  }

  /** After a backslash in a dollar formula: the next character is formula text. */
  function escaped(code: Code): State | undefined {
    if (code === codes.eof || markdownLineEnding(code)) return value(code)
    effects.consume(code)
    afterLoneBackslash = false
    hasContent = true
    return value
  }

  /** After a dollar: a run of exactly `length` dollars closes the formula, and a longer one ends the attempt. */
  function dollarRun(length: number): State {
    return function afterDollar(code: Code): State | undefined {
      if (code === codes.dollarSign) {
        effects.consume(code)
        run++
        return afterDollar
      }
      if (run > length) return nok(code)
      return run === length ? close(code) : formulaText(code)
    }
  }

  /** After a backslash: `close` closes the formula, `open` ends the attempt, and other characters are escaped. */
  function backslashPair(open: Code, closing: Code): State {
    return (code) => {
      if (code === closing) {
        effects.consume(code)
        return close
      }
      if (code === open) return nok(code)
      if (code === codes.eof || markdownLineEnding(code)) {
        afterLoneBackslash = true
        return formulaText(code)
      }
      effects.consume(code)
      return formulaText
    }
  }
  /** The marker sequence does not close the formula: it is formula text. */
  function formulaText(code: Code): State | undefined {
    candidate.type = 'mathValue'
    effects.exit('mathValue')
    trailingSpaces = 0
    hasContent = true
    return next(code)
  }

  function close(code: Code): State | undefined {
    effects.exit('mathDelimiter')
    return hasContent && parses(candidate) ? ok(code) : nok(code)
  }
}

/**
 * A check for {@link formula}: whether KaTeX parses the formula text from the current position of `context`
 * to the closing delimiter.
 */
function parsesFromHere(context: TokenizeContext, displayMode: boolean): (closing: Token) => boolean {
  const start = context.now()
  return closing => texParses(context.sliceSerialize({ start, end: closing.start }), displayMode)
}

/**
 * The number of block quotes that hold display math whose opening delimiter ends at `from` in `source`.
 * Display math starts the content of its line, so only whitespace and the markers of its block quotes, list
 * items, and footnote precede that delimiter there.
 */
function quoteDepthAt(source: string, from: number): number {
  let depth = 0
  for (let at = from - 3; !endsLineAt(source, at); at--) {
    if (source.charCodeAt(at) === codes.greaterThan) depth++
  }
  return depth
}

/**
 * Where the content of the line of `source` holding `index` starts, after whitespace and block quote markers.
 * @param source - The Markdown source.
 * @param index - A position on the line to read.
 * @param limit - The most markers to read; a further `>` is content of the line.
 * @returns The position of that content.
 */
function afterQuoteMarkers(source: string, index: number, limit: number): number {
  let depth = 0
  let at = Math.max(source.lastIndexOf('\n', index - 1), source.lastIndexOf('\r', index - 1)) + 1
  for (;;) {
    const code = source.charCodeAt(at)
    if (code === codes.space || code === codes.ht) at++
    else if (code !== codes.greaterThan || depth === limit) return at
    else {
      depth++
      at++
    }
  }
}

/**
 * Where `source` holds the closing delimiter of a formula whose text starts at `from`, by the rules of
 * {@link formula} without its content rules; `undefined` when there is none or text follows it on its line.
 * @param withinParagraph - Whether a blank line ends the search, as it ends a paragraph.
 */
function closingDelimiter(source: string, from: number, closer: Closer, withinParagraph: boolean): number | undefined {
  /** The markers of the block quotes that hold the formula: only these make a line blank, as they do inside a block quote. */
  const quoteDepth = quoteDepthAt(source, from)
  /**
   * Whether the current line holds only whitespace and those markers so far, as a blank line inside a
   * block quote does; the opening delimiter is on the first line.
   */
  let blankSoFar = false
  /** Markers of the formula's own block quote read so far on the current line. */
  let markers = quoteDepth
  /** `start` when the delimiter of `length` characters there ends its line. */
  const whenEndsLine = (start: number, length: number): number | undefined =>
    endsLineAfter(source, start + length) ? start : undefined
  // `source` holds characters: `codes.lf`, `codes.cr`, and `codes.ht`, not micromark's codes for them.
  for (let index = from; index < source.length; index++) {
    const code = source.charCodeAt(index)
    if (code === codes.lf || code === codes.cr) {
      if (blankSoFar && withinParagraph) return undefined
      if (code === codes.cr && source.charCodeAt(index + 1) === codes.lf) index++
      blankSoFar = true
      markers = 0
      continue
    }
    if (code === codes.greaterThan && markers < quoteDepth) markers++
    else if (code !== codes.space && code !== codes.ht) blankSoFar = false
    if (code === codes.backslash) {
      const next = source.charCodeAt(index + 1)
      if (!('dollars' in closer)) {
        if (next === closer.close) return whenEndsLine(index, 2)
        if (next === closer.open) return undefined
      }
      // The next character closes nothing, and a line ending is read as one above.
      if (next !== codes.lf && next !== codes.cr) index++
    } else if (code === codes.dollarSign && 'dollars' in closer) {
      let end = index + 1
      while (source.charCodeAt(end) === codes.dollarSign) end++
      if (end - index === closer.dollars) return whenEndsLine(index, closer.dollars)
      if (end - index > closer.dollars) return undefined
      index = end - 1
    }
  }
  return undefined
}

/**
 * Whether the delimiters of display math each have a line to themselves. The opening delimiter, which ends
 * at `from`, starts the content of its line, after the markers of its containers. Only whitespace and the
 * markers of the block quotes that hold the formula precede the closing delimiter at `closing`, which ends
 * its line.
 */
function delimitersOwnLines(source: string, from: number, closing: number): boolean {
  return endsLineAfter(source, from) && afterQuoteMarkers(source, closing, quoteDepthAt(source, from)) === closing
}

/**
 * The formula text of display math in `source` from `from` to `to`, without the block quote markers that
 * start its later lines. A line of a block quote repeats the markers of the line that opens the formula.
 */
function displayFormulaText(source: string, from: number, to: number): string {
  const quoteDepth = quoteDepthAt(source, from)
  const formulaText = source.slice(from, to)
  if (quoteDepth === 0) return formulaText
  return formulaText.replace(new RegExp(`(\\r\\n?|\\n)(?:[ \\t]*>){1,${quoteDepth}}`, 'g'), '$1')
}

/**
 * Consume one line ending. Unless `lazy`, fail when the next line only lazily continues the enclosing
 * container.
 */
function continuation(lazy: boolean): Construct {
  return {
    partial: true,
    tokenize(effects, ok, nok) {
      const lineStart: State = code => (!lazy && this.parser.lazy[this.now().line] ? nok(code) : ok(code))

      return (code) => {
        effects.enter(types.lineEnding)
        effects.consume(code)
        effects.exit(types.lineEnding)
        return lineStart
      }
    },
  }
}

const nonLazyContinuation = continuation(false)
const lazyContinuation = continuation(true)

/** A `$` directly after an unescaped `$` belongs to a run that an earlier attempt read as a whole. */
const startsDollarRun: Previous = function (code) {
  return code !== codes.dollarSign || this.events.at(-1)?.[1].type === types.characterEscape
}

/**
 * The math grammar as a micromark syntax extension for one parse; pair it with {@link mathFromMarkdown}.
 * @param source - The Markdown source of that parse. Display math reads ahead in it for its closing
 * delimiter before it takes any line, so that an opening delimiter without one leaves the lines after it to
 * the rest of the Markdown grammar.
 * @returns The micromark syntax extension.
 */
export function math(source: string): Extension {
  // micromark drops a byte order mark, and its offsets count from the character after it.
  const text = source.charCodeAt(0) === codes.byteOrderMarker ? source.slice(1) : source

  /**
   * Display math for one delimiter pair. Where a paragraph could start, the formula runs to the next closing
   * delimiter; where the formula would end a paragraph, it holds no blank line. That closing delimiter ends
   * its line, and KaTeX parses the formula before it: when text follows it, there is none, or the formula
   * does not parse, the attempt fails before it takes any line and leaves the lines to the rest of the
   * grammar, where `$$…$$` within a paragraph is inline math.
   *
   * The formula fails at a line that only lazily continues its block quote or list item, unless each
   * delimiter has a line to itself and no blank line lies between them: that formula stays in its container.
   *
   * The construct is concrete, like fenced code: formula lines such as `- c` or `> d` start no list or
   * block quote. An attempt that fails after it read such lines leaves their markers as text.
   */
  function displayMath(name: string, open: Code, closer: Closer): Construct {
    const marker = 'dollars' in closer ? codes.dollarSign : codes.backslash

    const tokenize: Tokenizer = function (effects, ok, nok) {
      const endsParagraph = this.interrupt === true
      const offset = this.now().offset
      /** Whether each delimiter has a line to itself and no blank line lies between them. */
      let ownLines = false

      // Where the formula would end a paragraph, the read-ahead in `afterOpen` has already found its closing
      // delimiter before any blank line. A formula whose delimiters have their own lines also takes lines
      // that only lazily continue its block quote or list item.
      const lineEnding: LineEnding = (_hardBreak, next, lineNok) =>
        effects.attempt(
          ownLines ? lazyContinuation : nonLazyContinuation,
          factorySpace(effects, next, types.linePrefix),
          lineNok,
        )

      return start

      function start(code: Code): State | undefined {
        effects.enter('mathFlow')
        effects.enter('mathDelimiter')
        effects.consume(code)
        return second
      }

      function second(code: Code): State | undefined {
        if (code !== open) return nok(code)
        effects.consume(code)
        effects.exit('mathDelimiter')
        return afterOpen
      }

      function afterOpen(code: Code): State | undefined {
        // Three or more dollars open nothing.
        if (marker === codes.dollarSign && code === codes.dollarSign) return nok(code)
        // Read ahead before taking any line: lines that a failed attempt read keep their markers as text.
        const from = offset + 2
        const beforeBlank = closingDelimiter(text, from, closer, true)
        const closing = beforeBlank ?? (endsParagraph ? undefined : closingDelimiter(text, from, closer, false))
        if (closing === undefined || !texParses(displayFormulaText(text, from, closing), true)) return nok(code)
        ownLines = beforeBlank !== undefined && delimitersOwnLines(text, from, beforeBlank)
        // The read-ahead has checked the formula.
        return formula(effects, closer, lineEnding, () => true, afterClose, nok)(code)
      }

      function afterClose(code: Code): State | undefined {
        effects.exit('mathFlow')
        // The read-ahead found only whitespace after the closing delimiter on its line.
        return factorySpace(effects, ok, types.whitespace)(code)
      }
    }

    return { concrete: true, name, tokenize }
  }

  /** A line ending inside inline math: formula text unless Markdown reads it as a hard break. */
  function softLineEnding(effects: Effects): LineEnding {
    return (hardBreak, next, nok) => (code) => {
      if (hardBreak) return nok(code)
      effects.enter(types.lineEnding)
      effects.consume(code)
      effects.exit(types.lineEnding)
      return next
    }
  }

  /**
   * `$…$` and `$$…$$` as inline math. `$…$` additionally separates formulas from currency amounts, shell
   * variables, and code spans by {@link barsSingleDollar}: the opening `$` follows no such character, and
   * the first unescaped `$` after it closes the formula only when none follows it; otherwise the opening
   * `$` is text.
   */
  const tokenizeDollarText: Tokenizer = function (effects, ok, nok) {
    const before = this.previous
    const offset = (): number => this.now().offset
    const parses = (): ((closing: Token) => boolean) => parsesFromHere(this, false)

    return start

    function start(code: Code): State | undefined {
      effects.enter('mathText')
      effects.enter('mathDelimiter')
      effects.consume(code)
      return afterFirstDollar
    }

    function afterFirstDollar(code: Code): State | undefined {
      if (code === codes.dollarSign) {
        effects.consume(code)
        return afterSecondDollar
      }
      effects.exit('mathDelimiter')
      if (barsSingleDollar(before)) return nok(code)
      return formula(effects, singleDollar, softLineEnding(effects), parses(), afterSingleClose, nok)(code)
    }

    function afterSecondDollar(code: Code): State | undefined {
      // Three or more dollars open nothing.
      if (code === codes.dollarSign) return nok(code)
      effects.exit('mathDelimiter')
      return formula(effects, doubleDollar, softLineEnding(effects), parses(), close, nok)(code)
    }

    function afterSingleClose(code: Code): State | undefined {
      // A backslash that ends the line is a hard break, not a TeX command.
      if (code === codes.backslash && endsLineAt(text, offset() + 1)) return close(code)
      return barsSingleDollar(code) ? nok(code) : close(code)
    }

    function close(code: Code): State | undefined {
      effects.exit('mathText')
      return ok(code)
    }
  }

  /** `\(…\)` as inline math. `\[…\]` within a line stays a pair of Markdown escapes. */
  const tokenizeParenthesisText: Tokenizer = function (effects, ok, nok) {
    const parses = (): ((closing: Token) => boolean) => parsesFromHere(this, false)

    return start

    function start(code: Code): State | undefined {
      effects.enter('mathText')
      effects.enter('mathDelimiter')
      effects.consume(code)
      return open
    }

    function open(code: Code): State | undefined {
      if (code !== codes.leftParenthesis) return nok(code)
      effects.consume(code)
      effects.exit('mathDelimiter')
      return formula(effects, parenthesis, softLineEnding(effects), parses(), close, nok)
    }

    function close(code: Code): State | undefined {
      effects.exit('mathText')
      return ok(code)
    }
  }

  return {
    flow: {
      [codes.dollarSign]: displayMath('mathDollarFlow', codes.dollarSign, doubleDollar),
      [codes.backslash]: displayMath('mathBracketFlow', codes.leftSquareBracket, bracket),
    },
    text: {
      [codes.dollarSign]: { name: 'mathDollarText', previous: startsDollarRun, tokenize: tokenizeDollarText },
      [codes.backslash]: { name: 'mathParenthesisText', tokenize: tokenizeParenthesisText },
    },
  }
}

/**
 * Compile the tokens of {@link math} to `math` and `inlineMath` mdast nodes, for one parse.
 * @returns The mdast-util-from-markdown extension.
 */
export function mathFromMarkdown(): FromMarkdownExtension {
  /** Inline math nodes written with `$$…$$`: display math when they are the whole content of their block. */
  const doubleDollarInline = new WeakSet<Nodes>()

  function exitMath(this: CompileContext, token: Token): void {
    this.exit(token)
  }

  /**
   * Turn `$$…$$` that is the whole content of a paragraph or heading into display math. Such a paragraph is
   * one that display math could not take as a block, for example one whose second line only lazily
   * continues its list item.
   */
  function displayWholeBlocks(parent: Parent): void {
    parent.children = parent.children.map((child) => {
      if (child.type !== 'paragraph' && child.type !== 'heading') {
        if ('children' in child) displayWholeBlocks(child)
        return child
      }
      const [only, ...others] = child.children
      if (only === undefined || others.length > 0 || !doubleDollarInline.has(only)) return child
      // `doubleDollarInline` holds inline math nodes only.
      const display: DisplayMath = { type: 'math', value: (only as InlineMath).value, position: only.position }
      // Display math takes the place of the paragraph, and is the content of the heading.
      if (child.type === 'paragraph') return display
      child.children = [display]
      return child
    })
  }
  return {
    enter: {
      mathFlow(token) {
        this.enter({ type: 'math', value: '' }, token)
      },
      mathText(token) {
        this.enter({ type: 'inlineMath', value: '' }, token)
      },
    },
    exit: {
      mathDelimiter(token) {
        // Delimiter tokens occur only inside the math node that the enclosing formula token entered.
        const node = this.stack.at(-1) as DisplayMath | InlineMath
        const start = this.data.mathValueStart
        if (start === undefined) {
          this.data.mathValueStart = token.end
          if (node.type === 'inlineMath' && this.sliceSerialize(token) === '$$') doubleDollarInline.add(node)
        } else {
          // The slice holds the formula's lines without the markers of enclosing block quotes and lists.
          node.value = this.sliceSerialize({ start, end: token.start })
          this.data.mathValueStart = undefined
        }
      },
      mathFlow: exitMath,
      mathText: exitMath,
    },
    transforms: [(tree: Root) => { displayWholeBlocks(tree) }],
  }
}
