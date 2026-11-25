/**
 * TeX math grammar for settled Markdown. The micromark constructs tokenize math in the same pass as code
 * spans and emphasis, so Markdown markers inside a formula stay TeX; {@link mathFromMarkdown} compiles
 * their tokens to mdast nodes that the renderer typesets.
 *
 * The rules prefer leaving a malformed formula as text over typesetting prose or currency amounts:
 *
 * - Display math owns its lines: `$$…$$` or `\[…\]` alone on one line, or a fence of a delimiter alone on a
 *   line, formula lines, and the closing delimiter alone on a line. A fence without a closing line leaves
 *   its opening delimiter as text.
 * - Inline math stays on one line: `$$…$$` and `\(…\)` anywhere in a line, and `$…$` under the adjacency
 *   rules of {@link tokenizeDollarText}.
 *
 * Every attempt ends at the first delimiter that can decide it or at the end of its container, so parsing
 * work stays linear in the source length.
 */

import type { Literal } from 'mdast'
import type { CompileContext, Extension as FromMarkdownExtension } from 'mdast-util-from-markdown'
import { factorySpace } from 'micromark-factory-space'
import {
  asciiAlphanumeric,
  markdownLineEnding,
  markdownLineEndingOrSpace,
  unicodeWhitespace,
} from 'micromark-util-character'
import { codes, types } from 'micromark-util-symbol'
import type { Code, Construct, Effects, Extension, Previous, State, Token, Tokenizer } from 'micromark-util-types'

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
    /** The TeX source on one non-blank line of a formula; a formula has exactly one per such line. */
    mathValue: 'mathValue'
  }
}

/** The two-character opening and closing sequences of one delimiter pair. */
interface DelimiterPair {
  readonly open: readonly [Code, Code]
  readonly close: readonly [Code, Code]
}

const dollarPair: DelimiterPair = {
  open: [codes.dollarSign, codes.dollarSign],
  close: [codes.dollarSign, codes.dollarSign],
}

const parenthesisPair: DelimiterPair = {
  open: [codes.backslash, codes.leftParenthesis],
  close: [codes.backslash, codes.rightParenthesis],
}

const bracketPair: DelimiterPair = {
  open: [codes.backslash, codes.leftSquareBracket],
  close: [codes.backslash, codes.rightSquareBracket],
}

/** Whether `code` is a space, a tab, a line ending, or other Unicode whitespace. */
function whitespace(code: Code): boolean {
  // micromark encodes tabs and line endings as negative codes, which `unicodeWhitespace` does not match.
  return markdownLineEndingOrSpace(code) || unicodeWhitespace(code)
}

/** Tokenize the two characters of `sequence` as one delimiter; any other input fails. */
function delimiter(effects: Effects, sequence: readonly [Code, Code], ok: State, nok: State): State {
  return first

  function first(code: Code): State | undefined {
    if (code !== sequence[0]) return nok(code)
    effects.enter('mathDelimiter')
    effects.consume(code)
    return second
  }

  function second(code: Code): State | undefined {
    if (code !== sequence[1]) return nok(code)
    effects.consume(code)
    effects.exit('mathDelimiter')
    return ok
  }
}

/**
 * Tokenize a formula and its closing delimiter on the current line. A backslash keeps the character after
 * it from closing the formula, and the first unescaped closing sequence closes it. The attempt fails at the
 * end of the line, at a formula without a non-whitespace character, at a `$` inside `$$…$$` that does not
 * start the closing `$$`, and at a second opening backslash delimiter, which bounds the work of repeated
 * unclosed openers.
 */
function sameLineFormula(effects: Effects, pair: DelimiterPair, ok: State, nok: State): State {
  const closing: Construct = {
    partial: true,
    tokenize: (closeEffects, closeOk, closeNok) => delimiter(closeEffects, pair.close, closeOk, closeNok),
  }
  let hasContent = false

  return start

  function start(code: Code): State | undefined {
    effects.enter('mathValue')
    return value(code)
  }

  function value(code: Code): State | undefined {
    if (code === codes.eof || markdownLineEnding(code)) return nok(code)
    // Look ahead with the value token open so that it ends directly before the closing delimiter.
    if (code === pair.close[0]) return effects.check(closing, close, notClosing)(code)
    return consume(code)
  }

  function notClosing(code: Code): State | undefined {
    return code === codes.backslash ? consume(code) : nok(code)
  }

  function consume(code: Code): State | undefined {
    effects.consume(code)
    if (code === codes.backslash) return escaped
    if (!whitespace(code)) hasContent = true
    return value
  }

  function escaped(code: Code): State | undefined {
    if (code === codes.eof || markdownLineEnding(code)) return nok(code)
    if (pair.open[0] === codes.backslash && code === pair.open[1]) return nok(code)
    effects.consume(code)
    hasContent = true
    return value
  }

  function close(code: Code): State | undefined {
    if (!hasContent) return nok(code)
    effects.exit('mathValue')
    return delimiter(effects, pair.close, ok, nok)(code)
  }
}

/**
 * `$…$` and `$$…$$` within a line. `$$…$$` follows {@link sameLineFormula}. `$…$` additionally separates
 * formulas from currency amounts and shell variables:
 *
 * - the opening `$` does not follow an ASCII letter or digit, and a non-whitespace character follows it;
 * - the first unescaped `$` closes the formula only when it follows a non-whitespace character and precedes
 *   neither an ASCII letter or digit nor another `$`; otherwise the opening `$` stays text;
 * - a backtick leaves the opening `$` as text, so a `$` inside a later code span cannot close the formula.
 */
const tokenizeDollarText: Tokenizer = function (effects, ok, nok) {
  const before = this.previous
  /** Whether the last formula character was unescaped whitespace, which a closing `$` may not follow. */
  let afterWhitespace = false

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
      effects.exit('mathDelimiter')
      return sameLineFormula(effects, dollarPair, afterDoubleClose, nok)
    }
    effects.exit('mathDelimiter')
    if (asciiAlphanumeric(before) || whitespace(code)) return nok(code)
    effects.enter('mathValue')
    return single(code)
  }

  function afterDoubleClose(code: Code): State | undefined {
    if (code === codes.dollarSign) return nok(code)
    effects.exit('mathText')
    return ok(code)
  }

  function single(code: Code): State | undefined {
    if (code === codes.eof || markdownLineEnding(code) || code === codes.graveAccent) return nok(code)
    if (code === codes.dollarSign) {
      if (afterWhitespace) return nok(code)
      effects.exit('mathValue')
      effects.enter('mathDelimiter')
      effects.consume(code)
      effects.exit('mathDelimiter')
      return afterSingleClose
    }
    effects.consume(code)
    if (code === codes.backslash) return singleEscaped
    afterWhitespace = whitespace(code)
    return single
  }

  function singleEscaped(code: Code): State | undefined {
    if (code === codes.eof || markdownLineEnding(code)) return nok(code)
    effects.consume(code)
    // An escaped space is a TeX control space, which a closing `$` may follow.
    afterWhitespace = false
    return single
  }

  function afterSingleClose(code: Code): State | undefined {
    if (code === codes.dollarSign || asciiAlphanumeric(code)) return nok(code)
    effects.exit('mathText')
    return ok(code)
  }
}

/** A `$` directly after another `$` belongs to a longer run and opens nothing. */
const notAfterDollar: Previous = code => code !== codes.dollarSign

/** `\(…\)` within a line, following {@link sameLineFormula}. */
const tokenizeParenthesisText: Tokenizer = function (effects, ok, nok) {
  return start

  function start(code: Code): State | undefined {
    effects.enter('mathText')
    return delimiter(effects, parenthesisPair.open, sameLineFormula(effects, parenthesisPair, close, nok), nok)(code)
  }

  function close(code: Code): State | undefined {
    effects.exit('mathText')
    return ok(code)
  }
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

/** A line that holds only `sequence`, with optional whitespace around it. */
function delimiterLine(sequence: readonly [Code, Code]): Construct {
  return {
    partial: true,
    tokenize(effects, ok, nok) {
      const lineEnd: State = code => (code === codes.eof || markdownLineEnding(code) ? ok(code) : nok(code))

      return factorySpace(
        effects,
        delimiter(effects, sequence, factorySpace(effects, lineEnd, types.whitespace), nok),
        types.linePrefix,
      )
    },
  }
}

/**
 * Display math for one delimiter pair, in two forms:
 *
 * - the whole formula on one line between the delimiters, following {@link sameLineFormula}, with nothing
 *   but whitespace after the closing delimiter;
 * - a fence, like a code fence: the opening delimiter alone on a line, formula lines, and the closing
 *   delimiter alone on a line. Blank lines may separate formula lines; they and the leading whitespace of a
 *   formula line are not part of the formula.
 *
 * Unlike a code fence, a fence needs its closing line: the end of the document or of the enclosing container
 * leaves the opening delimiter as text. So does a formula line that contains an unescaped delimiter of the
 * pair, which TeX does not allow there: it ends the attempt of an opening line whose formula closes on the
 * same line as its last formula line, before a later fence can close it. Repeated unclosed `\[` lines
 * therefore cost linear work.
 *
 * The construct is concrete: formula lines such as `- c` or `> d` never start a list or a block quote. When
 * a fence fails, the lines it read keep their list and block quote markers as text for the same reason.
 */
function displayMath(name: string, pair: DelimiterPair): Construct {
  const closingLine = delimiterLine(pair.close)

  const tokenize: Tokenizer = function (effects, ok, nok) {
    let hasFormulaLine = false

    return start

    function start(code: Code): State | undefined {
      effects.enter('mathFlow')
      return delimiter(effects, pair.open, factorySpace(effects, afterOpen, types.whitespace), nok)(code)
    }

    function afterOpen(code: Code): State | undefined {
      if (markdownLineEnding(code)) return nextLine(code)
      if (code === codes.eof) return nok(code)
      return sameLineFormula(effects, pair, factorySpace(effects, afterSameLineClose, types.whitespace), nok)(code)
    }

    function afterSameLineClose(code: Code): State | undefined {
      if (code !== codes.eof && !markdownLineEnding(code)) return nok(code)
      effects.exit('mathFlow')
      return ok(code)
    }

    function nextLine(code: Code): State | undefined {
      return effects.attempt(nonLazyContinuation, lineStart, nok)(code)
    }

    function lineStart(code: Code): State | undefined {
      return effects.attempt(
        closingLine,
        afterClosingLine,
        factorySpace(effects, formulaLineStart, types.linePrefix),
      )(code)
    }

    function formulaLineStart(code: Code): State | undefined {
      if (code === codes.eof) return nok(code)
      // A blank line.
      if (markdownLineEnding(code)) return nextLine(code)
      effects.enter('mathValue')
      hasFormulaLine = true
      return formulaLine(code)
    }

    function formulaLine(code: Code): State | undefined {
      if (code === codes.eof) return nok(code)
      if (markdownLineEnding(code)) {
        effects.exit('mathValue')
        return nextLine(code)
      }
      effects.consume(code)
      if (code === pair.open[0]) return afterDelimiterStart
      if (code === codes.backslash) return escaped
      return formulaLine
    }

    function afterDelimiterStart(code: Code): State | undefined {
      if (code === pair.open[1] || code === pair.close[1]) return nok(code)
      return pair.open[0] === codes.backslash ? escaped(code) : formulaLine(code)
    }

    function escaped(code: Code): State | undefined {
      if (code === codes.eof || markdownLineEnding(code)) return formulaLine(code)
      effects.consume(code)
      return formulaLine
    }

    function afterClosingLine(code: Code): State | undefined {
      if (!hasFormulaLine) return nok(code)
      effects.exit('mathFlow')
      return ok(code)
    }
  }

  return { concrete: true, name, tokenize }
}
const syntax: Extension = {
  flow: {
    [codes.dollarSign]: displayMath('mathDollarFlow', dollarPair),
    [codes.backslash]: displayMath('mathBracketFlow', bracketPair),
  },
  text: {
    [codes.dollarSign]: { name: 'mathDollarText', previous: notAfterDollar, tokenize: tokenizeDollarText },
    [codes.backslash]: { name: 'mathParenthesisText', tokenize: tokenizeParenthesisText },
  },
}

/**
 * The math grammar as a micromark syntax extension; pair it with {@link mathFromMarkdown} on the same parse.
 * @returns The micromark syntax extension.
 */
export function math(): Extension {
  return syntax
}

function exitMath(this: CompileContext, token: Token): void {
  this.exit(token)
}

const compiler: FromMarkdownExtension = {
  enter: {
    mathFlow(token) {
      this.enter({ type: 'math', value: '' }, token)
    },
    mathText(token) {
      this.enter({ type: 'inlineMath', value: '' }, token)
    },
  },
  exit: {
    mathValue(token) {
      // Value tokens occur only inside the math node that the enclosing formula token entered.
      const node = this.stack.at(-1) as DisplayMath | InlineMath
      // One non-empty value token per non-blank formula line: a non-empty value means an earlier line.
      node.value += node.value === '' ? this.sliceSerialize(token) : `\n${this.sliceSerialize(token)}`
    },
    mathFlow: exitMath,
    mathText: exitMath,
  },
}

/**
 * Compile the tokens of {@link math} to `math` and `inlineMath` mdast nodes.
 * @returns The mdast-util-from-markdown extension.
 */
export function mathFromMarkdown(): FromMarkdownExtension {
  return compiler
}
