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

The model is Markdown's own: blocks first, then inline content within each block. Display math is a block that behaves like a code fence; inline math lies within one paragraph, heading, or table cell. Where two rule sets give acceptable results, the grammar takes the one with less code, and leaves the rarer input as text or as inline math.

Display math is written with `$$…$$` or `\[…\]`. It starts a line, and its first closing delimiter ends a line: when text follows that delimiter, the lines are left to the rest of the Markdown grammar, where `$$…$$` within a paragraph is inline math, so a sentence may start with `$$x$$`, and `\[1\] Smith` in a reference list stays a pair of escaped brackets. Display math occurs in three positions:

- Where a paragraph could start: at the start of the document, after a blank line or another block, and at the start of a block quote, list item, or footnote. The formula runs to the next closing delimiter, across line endings and blank lines.
- Inside a paragraph, which the formula ends: the formula holds no blank line, because a blank line ends the paragraph.
- As `$$…$$` that is the whole content of a heading or of a paragraph. Such a paragraph is one that display math could not take as a block, because its later lines only lazily continue its block quote or list item, as in `1. $$a` followed by an unindented `b$$`.

Inline math is written with `$…$`, `$$…$$`, or `\(…\)` and may span line endings that are not hard breaks. `$$…$$` that is not display math is inline math: a formula that text precedes on its first line or follows on its last. `\[…\]` within a line stays a pair of bracket escapes, because prose such as `see \[1\]` uses it for literal brackets. `$…$` additionally requires that no ASCII letter, digit, backtick, or backslash precedes the opening `$` or follows the closing `$`, except a backslash that ends the line as a hard break; the first unescaped `$` after the opening one decides the attempt, so in `Price $5. Let $\alpha$` the `$` after the amount cannot close the formula and opens `$\alpha$` instead.

In every form a backslash keeps the next character from closing the formula, and a formula needs at least one non-whitespace character. A run of dollars counts as a whole: only a run of exactly one or two dollars opens a formula, a longer run than the opening one ends the attempt, and one dollar inside `$$…$$` is formula text. `$ 1 $$ 2 $$ 3 $` therefore typesets only `2`. Inside `\(…\)` and `\[…\]`, a second opening delimiter ends the attempt.

An opening delimiter without its closing delimiter is text, and the Markdown after it renders normally. To allow that, display math reads ahead in the source to its first closing delimiter before its construct takes any line, and fails at once when there is none or text follows it on its line; inside a paragraph the read-ahead stops at a blank line, which includes a line that holds only the markers of the block quotes enclosing the formula. The construct is concrete, as fenced code is, so that list and quote markers on formula lines are formula text; a concrete construct that fails after it has read lines leaves those markers as text. The read-ahead does not know where an enclosing block quote or list item ends, so an attempt whose closing delimiter lies outside its container fails at the end of the container.

A formula that KaTeX cannot parse is handled like an opening delimiter without a closing one: the opening delimiter is text, and Markdown parsing continues directly after it, so the closing delimiter of that formula may open another. `$\frac{$ x $` therefore typesets only `x`. Display math checks the formula in its read-ahead, without the block quote markers that start its lines; inline math checks it when the tokenizer reaches the closing delimiter. The check calls KaTeX's parse-only entry, which its typings omit, so that it does not build a typeset tree it discards. The check uses the mode the formula is tokenized in, so a command that KaTeX accepts only in display math, such as `\tag`, leaves an inline `$$…$$` as text.

Every attempt ends at the first delimiter that decides it: the first unescaped `$` for `$…$`, the next run of two or more dollars for `$$…$$`, and the next opening or closing delimiter of the pair for backslash forms. No opening delimiter of the same kind lies between an opening delimiter and the delimiter that decided its attempt, so parsing work is linear in the source length, and KaTeX checks the text of each attempt once.

The streaming grammar has no math: a streaming reply shows TeX source until it settles.

## Alternatives considered

- **Keep upstream and add constructs beside it**, as #4484, #7441, and #9067 did: every rule that differs from upstream needs a construct that outranks upstream's for the same character, and the block rule needs recovery for what upstream already consumed. One owned rule set has no such ordering. This departs from the default of [preferring maintained dependencies](../process/2026-07-26-dependencies-over-hand-rolling.md) because the dependency no longer deleted owned code: the differing rules had to be owned either way.
- **Patch or fork `micromark-extension-math`**: the rules differ in most states of both upstream tokenizers, so little upstream code would remain, and a patch would tie them to upstream's file layout at every version bump.
- **Locate math in a pass over the parsed tree**: by then code spans and emphasis have consumed the backticks, asterisks, and underscores inside formulas, and list markers on formula lines have started lists.
- **Pandoc's `tex_math_dollars` rule for `$…$`**: it rejects a closing dollar only before a digit, so `$HOME/bin:$PATH` and similar variable pairs still typeset, and it rejects whitespace directly inside the dollars, so `$ x $` stays text. Rejecting a letter or digit on the outer side of both dollars keeps amounts and variables as text without the whitespace rule.
- **Leave the opening `$` as text when any backtick precedes the closing `$`**: an amount before a code span that ends in `$` would stay text, but so would every formula that contains a backtick. Rejecting a backtick only on the outer side of either dollar covers the code span and keeps those formulas.
- **Keep display math when text follows its closing delimiter**, parsing that text as a new line: `$$x$$ is the unknown` would show `x` as a block, and `\[1\] Smith` would typeset `1`. Keeping it only when the text is display math itself, so that `$$ 1 $$ $$ 2 $$` is two blocks, or when the formula holds a blank line, needs a second set of constructs for the rest of the line; both inputs are rare, and the first still typesets, as two inline formulas.
- **Split a paragraph at a line between hard breaks that holds only `$$…$$`**: it needs a pass that rebuilds paragraphs around such lines, for input that replies rarely write. Only a whole paragraph or heading is promoted.
- **Require display delimiters to own their lines**: `$$a` followed by `b$$`, and a closing `$$` at the end of the last formula line, would stay text, and replies do write both. Running to the next closing delimiter accepts them with one rule.
- **End display math at a blank line**: an opening delimiter without a closing one would then affect only its own paragraph. But `$$` reads as a code fence to authors, and formulas do put blank lines between rows, as in a long `aligned` environment.
- **Close unclosed display math at the end of its container**, as a code fence does: this is upstream's rule, which turns the rest of a reply into one formula.
- **Let display math that starts inside a paragraph run past a blank line**, as a code fence does: a `$$` at the start of any line of running text would then pair with a later `$$` in another paragraph.
- **Inside a paragraph, accept multi-line display math only as a fence**, with each delimiter alone on its line, and read other multi-line `$$` formulas as inline: the tokenizer would track where each delimiter sits on its line, for a distinction that authors do not rely on. One rule covers the one-line formula and the fence.
- **Find the closing delimiter by tokenizing alone**: without the read-ahead, an unclosed `$$` at the top level reads to the end of the document before it fails, and every list and quote marker after it shows as text.
- **Typeset a formula that does not parse as a KaTeX error**: delimiters around text that is not TeX are more often a misread pair, such as two amounts or a stray `$$`, than a formula, and the error replaces prose the reader needs. As text, the source stays readable and a later delimiter can still open a formula.
- **Use the grammar while streaming**: the incremental parser would have to hold a pending multi-line formula as its unstable tail and decide whether to typeset incomplete TeX. Deferred as a separate change.

## Consequences

Amount pairs such as `$5 and $10`, `$1-$2`, `us$14 and us$15`, `10$, 20$`, and `预算 $2400，已用 $135。` stay text, as do `$HOME/bin:$PATH` and an amount before a code span that ends in `$`. A formula whose delimiters share lines with its text, such as `$$a` followed by `b$$`, is display math. An unclosed display delimiter hides no Markdown after it. The package has one math rule set, two fewer dependencies, and no rule ordering against a second tokenizer.

The package now owns the tokenizer and its tests, the settled parse takes the source text a second time, for the read-ahead, and KaTeX parses each formula twice: once to check it and once to typeset it. A formula with a TeX error shows as its source, without an error message; a `math` code fence still renders the error. The rules misread some input, which the [package documentation](../../../../packages/client/ui-primitives/README.md) lists for authors:

- `$…$` typesets amounts that mix a leading and a trailing sign, such as `$5 or 10$.`, and leaves `$i$th` as text. Single-dollar syntax is ambiguous, and no adjacency rule separates every amount from every formula.
- A `$$` or `\[` where a paragraph could start pairs with the next closing delimiter anywhere later in its container, so a stray `$$` typesets the prose up to the next `$$`.
- Inside a paragraph, display math cannot hold a blank line or use lines that only lazily continue its block quote or list item. When text follows the first closing delimiter, the formula is inline math only if its lines form one paragraph without a hard break; a formula line that starts with `-` then starts a list, so `$$`, `x`, `- y`, `$$ tail` is a paragraph and a list.
- `$$…$$` that is the whole content of a heading or of a lazily continued paragraph is checked as inline math, so one that uses a display-only command such as `\tag` stays text.
- A `|` inside math splits a table cell, as it does for code spans, because the table row is read first. A row written without its leading `|` that is one `$$…$$` formula is display math instead, because display math is tried before a table at a `$`.
- When display math in a block quote or list item has its closing delimiter only outside that container, list and quote markers on the container's remaining lines show as text.

## Verification

[Grammar tests](../../../../packages/client/ui-primitives/tests/markdown-math.client.spec.ts) parse each accepted and rejected input and compare the math nodes and block types: display math where a paragraph could start, inside a paragraph, and in a heading, containers and lazy continuation, text after a closing delimiter, unclosed delimiters and the blocks after them, hard breaks, dollar runs, the single-dollar rules, and formulas that KaTeX cannot parse, with the delimiters after them. They also bound the time for 6,400 repeated unclosed or unparseable openers of every kind. [Rendering tests](../../../../packages/client/ui-primitives/tests/markdown.client.spec.tsx) cover KaTeX output, block versus inline typesetting, a formula in a heading, Markdown markers inside formulas, amounts, and an unclosed delimiter with the Markdown after it. The [web scenario](../../../../apps/web/tests/math-rendering.e2e.ts) pins the accessible result of a settled reply.
