# Agent Note: Self-owned math grammar for settled Markdown

Status: implemented

English | [中文](2026-11-25-self-owned-math-grammar.zh.md)

## Problem

Settled Markdown parsed math with `micromark-extension-math` and `mdast-util-math`, plus a compatibility extension that added `\(…\)`, `\[…\]`, and same-line `$$…$$` blocks beside them. Three upstream rules cannot be configured and do not fit model replies:

- Any two `$` in a paragraph pair, so `预算 $2400，已用 $135。` and `US$ 12,60/mês ... US$ 18` typeset the prose between two amounts (#7186).
- A `$$` line opens a block that closes at a later line holding exactly `$$`, and otherwise at the end of its container. An unclosed block, or one whose closing `$$` ends the last formula line as in `…\end{aligned}$$`, turns the rest of the reply into one KaTeX error.
- Text after an opening `$$` is fence metadata, so `$$a` followed by `b$$` drops `a` and never closes.

Each earlier correction added constructs beside upstream's and had to order them against upstream's for the same character: multi-line dollar blocks (#4484, reverted by #7629), block admission by a source prescan (#7441, halted at 3,304 added lines), and a Pandoc-style single-dollar rule (#9067, superseded by this decision).

## Decision

[math.ts](../../../../packages/client/ui-primitives/src/client/markdown/math.ts) owns the whole math grammar: one micromark syntax extension and the mdast compiler for its tokens. The two upstream packages and the compatibility extension are removed, and KaTeX still typesets the parsed formulas. The constructs sit in micromark's flow and text dispatch tables, so math is tokenized in the same pass as code spans, emphasis, and lists, and Markdown markers between math delimiters stay TeX: `` $$`1`$$ `` is a formula, and a formula line that starts with `-` starts no list.

The rules prefer leaving a malformed formula as text over typesetting prose. A formula that stays text still shows its TeX source, while prose typeset as math loses its spacing and reads as broken.

Display math owns its lines, in two forms:

- `$$…$$` or `\[…\]` alone on one line.
- A fence, written like a code fence: an opening `$$` or `\[` alone on a line, formula lines that blank lines may separate, and the closing `$$` or `\]` alone on a line.

A fence differs from a code fence in two ways, both of which leave the opening delimiter as text. It needs its closing line before the end of the document or of the enclosing block quote or list item, where a code fence closes implicitly. And a formula line that holds an unescaped delimiter of the pair ends the attempt, because TeX allows none there: the line is a formula that closes at the end of its last line, or belongs to another formula, so the opening line reads no further and a later fence keeps its own pair.

Both forms end an open paragraph, so a formula directly under its introducing sentence needs no blank lines. The construct is concrete in micromark's sense: block quote and list markers on formula lines are formula text.

Inline math stays on one line:

- `$$…$$` and `\(…\)` anywhere in a line. A `$$…$$` that shares its line with other text is inline math, not a block.
- `$…$` when the opening `$` does not follow an ASCII letter or digit, a non-whitespace character follows it, the first unescaped `$` after it follows a non-whitespace character and precedes neither an ASCII letter or digit nor another `$`, and no backtick comes before that `$`.

In every form a backslash keeps the next character from closing the formula, and a formula needs at least one non-whitespace character. `\[…\]` within a line stays a pair of bracket escapes, because prose such as `see \[1\]` uses it for literal brackets.

The first delimiter that can decide an attempt decides it: the first unescaped `$` for single-line dollar forms, the next `\(`, `\)`, `\[`, or `\]` for single-line backslash forms, and the next line that holds a delimiter for a fence. An attempt without one ends with its container, and the next attempt starts after the lines the previous one read, so parsing work is linear in the source length.

The streaming grammar has no math: a streaming reply shows TeX source until it settles.

## Alternatives considered

- **Keep upstream and add constructs beside it**, as #4484, #7441, and #9067 did: every rule that differs from upstream needs a construct that outranks upstream's for the same character, and the block rule needs recovery for what upstream already consumed. One owned rule set has no such ordering, and the module is about the size of the compatibility extension it replaces. This departs from the default of [preferring maintained dependencies](../process/2026-07-26-dependencies-over-hand-rolling.md) because the dependency no longer deleted owned code: the differing rules had to be owned either way.
- **Patch or fork `micromark-extension-math`**: the rules differ in most states of both upstream tokenizers, so little upstream code would remain, and a patch would tie them to upstream's file layout at every version bump.
- **Locate math in a pass over the parsed tree**: by then code spans and emphasis have consumed the backticks, asterisks, and underscores inside formulas, and list markers on formula lines have started lists.
- **Pandoc's `tex_math_dollars` rule for `$…$`**, which rejects a closing dollar only before a digit: `$HOME/bin:$PATH` and similar variable pairs still typeset. Rejecting a letter as well leaves `$i$th` as text, which is accepted.
- **Require blank lines around display math**: replies routinely place a formula directly under its introducing sentence, and a delimiter that owns its line is unambiguous without them.
- **Accept delimiters that share a line with part of a multi-line formula**, as in `$$a` followed by `b$$`, or a closing `$$` at the end of the last formula line: each accepted shape widens what a stray `$$` in prose can pair with across lines. The two accepted forms cover how well-formed replies write display math.
- **End a fence attempt at a blank line**: a fence without a closing line would then affect only its own paragraph, and a stray `$$` line could not pair with a `$$` line in a later paragraph. But a `$$` fence reads as a code fence to authors, and formulas do put blank lines between rows, as in a long `aligned` environment; such a formula would stay text and its closing line would open a fence over the prose after it. Ending the attempt at a line that holds a delimiter recovers the common malformed shape without that cost.
- **Close an unclosed fence at the end of its container**, as a code fence does: this is upstream's rule, which turns the rest of a reply into one formula.
- **Use the grammar while streaming**: the incremental parser would have to hold a pending multi-line formula as its unstable tail and decide whether to typeset incomplete TeX. Deferred as a separate change.

## Consequences

Amount pairs such as `$5 and $10`, `$1-$2`, `us$14 and us$15`, and `预算 $2400，已用 $135。` stay text, as do `$HOME/bin:$PATH` and a `$` before a later code span that ends in `$`. An opening delimiter line without a closing line stays text, and so does one whose formula closes at the end of its last line. The package has one math rule set, two fewer dependencies, and no rule ordering against a second tokenizer.

The package now owns the tokenizer and its tests. Some formulas that upstream typeset stay text: `$…$` followed directly by a letter or digit (`$i$th`), padded inside (`$ x $`), or containing a backtick; inline math that spans lines; display math whose delimiter shares a line with part of a multi-line formula; and `$$$…$$$`. Amounts that mix a leading and a trailing sign, such as `$5 or 10$.`, still pair: single-dollar syntax is ambiguous, and no adjacency rule separates every amount from every formula. A `|` inside math still splits a table cell, as it does for code spans, because the table row starts before the formula. A fence pairs its opening line with the next closing line, however far, so a stray `$$` line with no delimiter between it and the next `$$` line typesets the text between them as one formula. Because the display construct is concrete, list and quote markers stay text on the lines an opening line without a closing line read, up to the end of the document or of the enclosing block quote or list item; headings, tables, and code fences on those lines still render. The [package documentation](../../../../packages/client/ui-primitives/README.md) owns the user-facing syntax.

## Verification

[Grammar tests](../../../../packages/client/ui-primitives/tests/markdown-math.client.spec.ts) parse each accepted and rejected shape and compare the math nodes and block types, including blank lines inside a fence, the blocks after a fence without a closing line, and a fence ended by a formula line that holds a delimiter, and bound the time for 6,400 repeated unclosed openers of every kind. [Rendering tests](../../../../packages/client/ui-primitives/tests/markdown.client.spec.tsx) cover KaTeX output, block versus inline typesetting, Markdown markers inside formulas, amounts, and the Markdown after an unclosed opener. The [web scenario](../../../../apps/web/tests/math-rendering.e2e.ts) pins the accessible result of a settled reply that mixes formulas, amounts, and an unclosed opener.
