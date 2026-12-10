/** Serialize semantic draft spans without turning quoted references into gestures. */
import { formatQuoteText } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { DraftSnapshot } from '../contract/draft-editor.ts'

type DraftToken = { readonly kind: 'text'; text: string } | { readonly kind: 'quote'; readonly text: string }
interface DraftSpan {
  readonly offset: number
  readonly length: number
  readonly token: DraftToken
}

const QUOTE_SEPARATOR = '\n\n'

function pushText(tokens: DraftToken[], text: string): void {
  if (text === '') return
  const last = tokens.at(-1)
  if (last?.kind === 'text') last.text += text
  else tokens.push({ kind: 'text', text })
}

/** Keep only the typed line breaks of whitespace trimmed beside a quote. */
function lineBreaks(whitespace: string): string {
  return whitespace.replace(/[^\n]/gu, '')
}

/** Join tokens so the newline run beside each quote is one blank line plus the line breaks typed there. */
function joinQuoteBoundaries(tokens: readonly DraftToken[]): string {
  return tokens.map((token, index) => {
    const afterQuote = tokens[index - 1]?.kind === 'quote'
    if (token.kind === 'quote') return (afterQuote ? QUOTE_SEPARATOR : '') + formatQuoteText(token.text)
    const beforeQuote = tokens[index + 1]?.kind === 'quote'
    const start = afterQuote ? token.text.length - token.text.trimStart().length : 0
    const end = beforeQuote ? token.text.trimEnd().length : token.text.length
    if (start >= end) return afterQuote && beforeQuote ? QUOTE_SEPARATOR + lineBreaks(token.text) : ''
    return (afterQuote ? QUOTE_SEPARATOR + lineBreaks(token.text.slice(0, start)) : '')
      + token.text.slice(start, end)
      + (beforeQuote ? lineBreaks(token.text.slice(end)) + QUOTE_SEPARATOR : '')
  }).join('')
}

/**
 * Serialize the captured draft through reference codecs, formatting quotes as Markdown.
 * @param draft - one semantic draft revision.
 * @param serializeReference - owner-routed reference serializer.
 * @returns synchronous content without references, otherwise the resolving promise.
 */
export function serializeDraftPrompt(
  draft: DraftSnapshot,
  serializeReference: (source: string, ref: string) => Promise<string>,
): string | Promise<string> {
  const build = (references: readonly DraftSpan[]): string => {
    const spans = [
      ...references,
      ...(draft.quotes ?? []).map(quote => ({ offset: quote.offset, length: quote.length,
        token: { kind: 'quote' as const, text: quote.text } })),
    ].sort((a, b) => a.offset - b.offset)
    const tokens: DraftToken[] = []
    let cursor = 0
    for (const span of spans) {
      pushText(tokens, draft.text.slice(cursor, span.offset))
      if (span.token.kind === 'text') pushText(tokens, span.token.text)
      else tokens.push(span.token)
      cursor = span.offset + span.length
    }
    pushText(tokens, draft.text.slice(cursor))
    const first = tokens[0]
    if (first?.kind === 'text') first.text = first.text.trimStart()
    const last = tokens.at(-1)
    if (last?.kind === 'text') last.text = last.text.trimEnd()
    return joinQuoteBoundaries(tokens)
  }
  if (draft.references.length === 0) return build([])
  return Promise.all(draft.references.map(async reference => ({
    offset: reference.offset, length: reference.length,
    token: { kind: 'text' as const, text: await serializeReference(reference.source, reference.ref) },
  }))).then(build)
}
