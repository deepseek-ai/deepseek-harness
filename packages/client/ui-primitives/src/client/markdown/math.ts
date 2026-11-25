/**
 * TeX math grammar for settled Markdown: micromark constructs that tokenize math in the same pass as code
 * spans, emphasis, and lists, so Markdown markers inside a formula stay TeX, and the mdast compiler for their
 * tokens.
 *
 * Display math, written with `$$…$$` or `\[…\]`, starts a line and its closing delimiter ends a line:
 *
 * - where a paragraph could start, the formula runs to the next closing delimiter, across line endings and
 *   blank lines, like a code fence;
 * - inside a paragraph, which it ends, the formula is on one line, or it is a fence: each delimiter alone
 *   on its line, with no blank line between them.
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
 * An opening delimiter without its closing delimiter is text. {@link UnclosedMath} marks the opening
 * delimiter of display math that found none, so that the renderer can tell the author where a formula
 * failed.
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
import type { Code, Construct, Effects, Extension, Point, Previous, State, Token, Tokenizer } from 'micromark-util-types'

/** Display math: a formula typeset as its own block. `value` is the TeX source without delimiters. */
export interface DisplayMath extends Literal {
  type: 'math'
}

/** Inline math: a formula typeset within a line of text. `value` is the TeX source without delimiters. */
export interface InlineMath extends Literal {
  type: 'inlineMath'
}

/**
 * The opening delimiter of display math that has no closing delimiter. `value` is the text to show: `$$`,
 * or `[` for `\[`, as Markdown shows an escaped bracket.
 */
export interface UnclosedMath extends Literal {
  type: 'unclosedMath'
}

declare module 'mdast' {
  interface BlockContentMap {
    math: DisplayMath
  }
  interface PhrasingContentMap {
    inlineMath: InlineMath
    /** Display math is the only child of a heading whose whole content is `$$…$$`. */
    math: DisplayMath
    unclosedMath: UnclosedMath
  }
  interface RootContentMap {
    math: DisplayMath
    inlineMath: InlineMath
    unclosedMath: UnclosedMath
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
    /** The opening delimiter of display math that has no closing delimiter. */
    mathUnclosed: 'mathUnclosed'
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
 * in amounts and shell variables, or a backtick, as at the edge of a code span.
 */
function barsSingleDollar(code: Code): boolean {
  return asciiAlphanumeric(code) || code === codes.graveAccent
}

/**
 * Tokenize formula text and the closing delimiter, starting after the opening delimiter. Fails at the end
 * of the content, where `lineEnding` fails, at a dollar run longer than the closing one, at a second
 * opening backslash delimiter, and at a formula without a non-whitespace character.
 */
function formula(effects: Effects, closer: Closer, lineEnding: LineEnding, ok: State, nok: State): State {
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
    return hasContent ? ok(code) : nok(code)
  }
}

/**
 * Whether `source` holds the closing delimiter of a formula whose text starts at `from`, by the rules of
 * {@link formula} without its content rule.
 * @param withinParagraph - Whether a blank line ends the search, as it ends a paragraph.
 */
function closes(source: string, from: number, closer: Closer, withinParagraph: boolean): boolean {
  /** Whether the current line holds only whitespace so far; the opening delimiter is on the first line. */
  let blankSoFar = false
  // `source` holds characters: `codes.lf`, `codes.cr`, and `codes.ht`, not micromark's codes for them.
  for (let index = from; index < source.length; index++) {
    const code = source.charCodeAt(index)
    if (code === codes.lf || code === codes.cr) {
      if (blankSoFar && withinParagraph) return false
      if (code === codes.cr && source.charCodeAt(index + 1) === codes.lf) index++
      blankSoFar = true
      continue
    }
    if (code !== codes.space && code !== codes.ht) blankSoFar = false
    if (code === codes.backslash) {
      const next = source.charCodeAt(index + 1)
      if (!('dollars' in closer)) {
        if (next === closer.close) return true
        if (next === closer.open) return false
      }
      // The next character closes nothing, and a line ending is read as one above.
      if (next !== codes.lf && next !== codes.cr) index++
    } else if (code === codes.dollarSign && 'dollars' in closer) {
      let end = index + 1
      while (source.charCodeAt(end) === codes.dollarSign) end++
      if (end - index === closer.dollars) return true
      if (end - index > closer.dollars) return false
      index = end - 1
    }
  }
  return false
}
/** Consume one line ending and fail when the next line only lazily continues the enclosing container. */
const nonLazyContinuation: Construct = {
  partial: true,
  tokenize(effects, ok, nok) {
    const lineStart: State = code => (this.parser.lazy[this.now().line] ? nok(code) : ok(code))

    return (code) => {
      effects.enter(types.lineEnding)
      effects.consume(code)
      effects.exit(types.lineEnding)
      return lineStart
    }
  },
}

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
  /** Offsets of opening delimiters where display math started and found no closing delimiter. */
  const unclosed = new Set<number>()

  /**
   * Display math for one delimiter pair. The closing delimiter ends its line: when text follows it, the
   * attempt fails and leaves the lines to a paragraph, where `$$…$$` is inline math.
   *
   * Where a paragraph could start, the formula runs to the next closing delimiter, and an attempt that
   * finds none records its opening delimiter in `unclosed`. Where the formula would end a paragraph, it is
   * on one line, or it is a fence: each delimiter alone on its line, with no blank line between them.
   *
   * The construct is concrete, like fenced code: formula lines such as `- c` or `> d` start no list or
   * block quote. An attempt that fails after it read such lines leaves their markers as text.
   */
  function displayMath(name: string, open: Code, closer: Closer): Construct {
    const marker = 'dollars' in closer ? codes.dollarSign : codes.backslash

    const tokenize: Tokenizer = function (effects, ok, nok) {
      const endsParagraph = this.interrupt === true
      const offset = this.now().offset
      const position = (): number => this.now().offset
      /** Where the delimiter that was tokenized last starts. */
      const delimiterStart = (): number | undefined => this.events.at(-1)?.[1].start.offset
      /** Whether only whitespace follows the opening delimiter on its line. */
      let opensFence = false
      /** Where the text of the current formula line starts, after its indentation. */
      let lineStart = -1

      const fail: State = (code) => {
        if (!endsParagraph) unclosed.add(offset)
        return nok(code)
      }

      const lineEnding: LineEnding = (_hardBreak, next, lineNok) => {
        // A formula that ends a paragraph spans lines only as a fence.
        if (endsParagraph && !opensFence) return lineNok
        return effects.attempt(nonLazyContinuation, factorySpace(effects, afterIndentation, types.linePrefix), lineNok)

        function afterIndentation(code: Code): State | undefined {
          // A blank line ends the paragraph that a formula would end, and the formula with it.
          if (endsParagraph && markdownLineEnding(code)) return lineNok(code)
          lineStart = position()
          return next(code)
        }
      }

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
        return factorySpace(effects, afterOpenWhitespace, types.whitespace)(code)
      }

      function afterOpenWhitespace(code: Code): State | undefined {
        opensFence = markdownLineEnding(code)
        // Read ahead before taking any line: lines that a failed attempt read keep their markers as text.
        if (!closes(text, offset + 2, closer, endsParagraph)) return fail(code)
        return formula(effects, closer, lineEnding, afterClose, fail)(code)
      }

      function afterClose(code: Code): State | undefined {
        const closesFence = delimiterStart() === lineStart
        effects.exit('mathFlow')
        // A formula that ends a paragraph has both delimiters alone on their lines, or neither.
        if (endsParagraph && closesFence !== opensFence) return nok(code)
        return factorySpace(effects, afterFormula, types.whitespace)(code)
      }

      function afterFormula(code: Code): State | undefined {
        return code === codes.eof || markdownLineEnding(code) ? ok(code) : nok(code)
      }
    }

    return { concrete: true, name, tokenize }
  }
  /**
   * The two characters of an opening delimiter recorded in `unclosed`. Registered after the inline math of
   * its character, which reads `$$…$$` in a paragraph whose lines display math could not take, such as one
   * that continues lazily after a block quote.
   */
  const tokenizeUnclosed: Tokenizer = function (effects, ok, nok) {
    const isUnclosed = unclosed.has(this.now().offset)

    return (first) => {
      if (!isUnclosed) return nok(first)
      effects.enter('mathUnclosed')
      effects.consume(first)
      return (second) => {
        effects.consume(second)
        effects.exit('mathUnclosed')
        return ok
      }
    }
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
      return formula(effects, singleDollar, softLineEnding(effects), afterSingleClose, nok)(code)
    }

    function afterSecondDollar(code: Code): State | undefined {
      // Three or more dollars open nothing.
      if (code === codes.dollarSign) return nok(code)
      effects.exit('mathDelimiter')
      return formula(effects, doubleDollar, softLineEnding(effects), close, nok)(code)
    }

    function afterSingleClose(code: Code): State | undefined {
      return barsSingleDollar(code) ? nok(code) : close(code)
    }

    function close(code: Code): State | undefined {
      effects.exit('mathText')
      return ok(code)
    }
  }

  /** `\(…\)` as inline math. `\[…\]` within a line stays a pair of Markdown escapes. */
  const tokenizeParenthesisText: Tokenizer = function (effects, ok, nok) {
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
      return formula(effects, parenthesis, softLineEnding(effects), close, nok)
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
      [codes.dollarSign]: [
        { name: 'mathDollarText', previous: startsDollarRun, tokenize: tokenizeDollarText },
        // micromark attempts every construct of a character when the `previous` of any one allows it.
        { name: 'mathUnclosedDollar', previous: startsDollarRun, tokenize: tokenizeUnclosed },
      ],
      [codes.backslash]: [
        { name: 'mathParenthesisText', tokenize: tokenizeParenthesisText },
        { name: 'mathUnclosedBracket', tokenize: tokenizeUnclosed },
      ],
    },
  }
}

/**
 * Compile the tokens of {@link math} to `math`, `inlineMath`, and `unclosedMath` mdast nodes, for one parse.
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
      mathUnclosed(token) {
        const delimiter = this.sliceSerialize(token)
        const value = delimiter === '$$' ? delimiter : delimiter.slice(1)
        // A table row is read before math, so display math cannot start in a cell: the delimiter is plain text there.
        const inTableCell = this.stack.some(node => node.type === 'tableCell')
        this.enter(inTableCell ? { type: 'text', value } : { type: 'unclosedMath', value }, token)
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
          node.value = this.sliceSerialize({ start, end: token.start }).trim()
          this.data.mathValueStart = undefined
        }
      },
      mathFlow: exitMath,
      mathText: exitMath,
      mathUnclosed: exitMath,
    },
    transforms: [(tree: Root) => { displayWholeBlocks(tree) }],
  }
}
