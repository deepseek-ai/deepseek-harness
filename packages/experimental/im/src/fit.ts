/**
 * Real platform-limit overflow fitting (`options.fitLimit: true`): invoked ONLY after `vendor/im` rejects an element
 * tree with an unpublished platform limit error (`PlatformError('limit', published: 'no')` or `StreamLimitError`).
 *
 * Preserves root envelope (`<quote>`, `<title>`), root directives, and trailing `<small>` footer / interactive
 * controls where possible; structurally trims body elements via binary search verified offline with `bot.render()`.
 */
import {
  directive, EXPRESSIVE_DIRECTIVE, h, normalize, PlatformError, STREAMABLE_DIRECTIVE, StreamLimitError,
  type Bot, type ContentDirectives, type Element, type Fragment, type SendOptions, type Target,
} from '@deepseek-ai/cordis-plugin-im-core'

/** Truncation notice appended when body content is structurally trimmed to satisfy platform limits. */
export const TRUNCATION_NOTICE = '…（内容超出平台上限，已截断）'

/** Root envelope tags kept intact ahead of trimmed body content. */
const ENVELOPE_TAGS: ReadonlySet<string> = new Set(['quote', 'title'])

/** Trailing interactive/control tags preserved after body trimming when platform limits allow. */
const INTERACTIVE_TAGS: ReadonlySet<string> = new Set(['button', 'button-group', 'form', 'input', 'select'])

/** Atomic container tags inside body kept whole or dropped intact rather than partially stripped. */
const ATOMIC_CONTAINER_TAGS: ReadonlySet<string> = new Set(['button-group', 'form', 'select'])

/**
 * Whether an error represents an unpublished platform size/count limit refusal that is safe to retry after fitting.
 *
 * @param error - error thrown by `bot.send` or `stream.close`.
 * @returns `true` only for `PlatformError('limit', published: 'no')` or `StreamLimitError`.
 */
export function isUnpublishedLimitError(error: unknown): boolean {
  return (PlatformError.is(error) && error.kind === 'limit' && error.published === 'no')
    || error instanceof StreamLimitError
}

/**
 * Attach active root `<meta>` directives around a `<message>` root for `bot.render` / `bot.send`.
 *
 * @param content - normalized `<message>` root without `<meta>` directives.
 * @param directives - root directive flags to apply.
 * @returns `content` unchanged when no directives are active, otherwise a `<message>` prefixed with `<meta>` elements.
 */
export function applyDirectives(content: Element<'message'>, directives: ContentDirectives): Fragment {
  const metas: Element[] = []
  if (directives.preferStreamableMode) metas.push(directive(STREAMABLE_DIRECTIVE, true))
  if (directives.preferExpressiveMode) metas.push(directive(EXPRESSIVE_DIRECTIVE, true))
  if (metas.length === 0) return content
  return h('message', ...metas, ...content.children)
}

/**
 * Structurally trim `content` to fit the platform's real `mode.check()` limits verified offline via `bot.render()`.
 *
 * @param bot - bot whose `render()` validates candidate trees without network I/O.
 * @param target - publication target chat.
 * @param content - normalized `<message>` element tree (already containing `<quote>` if any, no `<meta>`).
 * @param directives - root directives to apply during offline render verification.
 * @param options - send options forwarded to `bot.render()`.
 * @returns a valid normalized `<message>` tree (without `<meta>` directives) that fits within platform limits, or
 *   envelope + truncation notice if even minimal body exceeds limits.
 */
export async function fitElementTree(
  bot: Bot,
  target: Target,
  content: Element<'message'>,
  directives: ContentDirectives,
  options: SendOptions = {},
): Promise<Element<'message'>> {
  const { envelope, body, tail } = partitionMessage(content)
  const notice = h('small', h.text(TRUNCATION_NOTICE))

  const build = (bodyNodes: readonly Element[], includeTail: boolean): Element<'message'> =>
    normalize(h('message', ...envelope, ...bodyNodes, notice, ...includeTail ? tail : []))

  const fits = async (candidate: Element<'message'>): Promise<boolean> => {
    try {
      await bot.render(target, applyDirectives(candidate, directives), options)
      return true
    } catch (error) {
      if (PlatformError.is(error) && error.kind === 'limit') return false
      throw error
    }
  }

  let keepTail = false
  let baseFits: boolean
  if (tail.length > 0 && await fits(build([], true))) {
    keepTail = true
    baseFits = true
  } else {
    baseFits = await fits(build([], false))
  }

  if (!baseFits) {
    return build([], false)
  }

  const total = measureList(body)
  if (total === 0) {
    return build([], keepTail)
  }

  if (await fits(build(body, keepTail))) {
    // Dropping an oversized tail already brought the full body within platform limits.
    if (!keepTail && tail.length > 0) return build(body, false)
    // Otherwise offline `bot.render()` accepted the full content, meaning the refusal came from a server-side limit
    // stricter than `mode.check()`: shrink conservatively by half so the retry sends a genuinely smaller payload.
    return build(trimList(body, Math.floor(total / 2)), keepTail)
  }

  let lo = 1
  let hi = total - 1
  let best = 0
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2)
    if (await fits(build(trimList(body, mid), keepTail))) {
      best = mid
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  return build(trimList(body, best), keepTail)
}

interface PartitionedMessage {
  envelope: Element[]
  body: Element[]
  tail: Element[]
}

function partitionMessage(content: Element<'message'>): PartitionedMessage {
  const envelope: Element[] = []
  const rest: Element[] = []
  for (const child of content.children) {
    if (ENVELOPE_TAGS.has(child.type)) envelope.push(child)
    else rest.push(child)
  }
  const tail: Element[] = []
  let last = rest.at(-1)
  while (last !== undefined && (last.type === 'small' || INTERACTIVE_TAGS.has(last.type))) {
    tail.unshift(last)
    rest.pop()
    last = rest.at(-1)
  }
  if (rest.length === 0) {
    const interactive: Element[] = []
    for (const item of tail) {
      if (INTERACTIVE_TAGS.has(item.type)) interactive.push(item)
      else rest.push(item)
    }
    return { envelope, body: rest, tail: interactive }
  }
  return { envelope, body: rest, tail }
}

function codePoints(text: string): string[] {
  return Array.from(text)
}

function measureElement(node: Element): number {
  if (node.type === 'text') return codePoints(node.attrs.content).length
  if (node.children.length === 0) return 1
  if (node.type === 'fallback') {
    let max = 1
    for (const candidate of node.children) {
      const cost = measureElement(candidate)
      if (cost > max) max = cost
    }
    return max
  }
  let total = 0
  for (const child of node.children) total += measureElement(child)
  return total
}

function measureList(nodes: readonly Element[]): number {
  let total = 0
  for (const node of nodes) total += measureElement(node)
  return total
}

function cloneWithChildren(node: Element, children: Element[]): Element {
  return {
    type: node.type,
    attrs: node.attrs,
    children,
    ...node.key === undefined ? {} : { key: node.key },
  } as Element
}

function trimElement(node: Element, budget: { remaining: number }): Element | undefined {
  if (node.type === 'text') {
    const chars = codePoints(node.attrs.content)
    if (chars.length <= budget.remaining) {
      budget.remaining -= chars.length
      return node
    }
    const sliced = chars.slice(0, budget.remaining).join('')
    budget.remaining = 0
    return h.text(sliced)
  }
  if (node.children.length === 0) {
    budget.remaining -= 1
    return node
  }
  if (ATOMIC_CONTAINER_TAGS.has(node.type)) {
    const cost = measureElement(node)
    if (cost <= budget.remaining) {
      budget.remaining -= cost
      return node
    }
    budget.remaining = 0
    return undefined
  }
  if (node.type === 'table') {
    const rows: Element[] = []
    for (const row of node.children) {
      const cost = measureElement(row)
      if (cost <= budget.remaining) {
        rows.push(row)
        budget.remaining -= cost
      } else {
        budget.remaining = 0
        break
      }
    }
    return rows.length > 0 ? cloneWithChildren(node, rows) : undefined
  }
  if (node.type === 'fallback') {
    const start = budget.remaining
    let minRemaining = start
    const trimmedCases: Element[] = []
    for (const candidate of node.children) {
      const sub = { remaining: start }
      const kept = trimChildren(candidate.children, sub)
      if (kept.length === 0) {
        budget.remaining = 0
        return undefined
      }
      if (sub.remaining < minRemaining) minRemaining = sub.remaining
      trimmedCases.push(cloneWithChildren(candidate, kept))
    }
    budget.remaining = minRemaining
    return cloneWithChildren(node, trimmedCases)
  }
  const kept = trimChildren(node.children, budget)
  return kept.length > 0 ? cloneWithChildren(node, kept) : undefined
}

function trimChildren(nodes: readonly Element[], budget: { remaining: number }): Element[] {
  const kept: Element[] = []
  for (const child of nodes) {
    if (budget.remaining <= 0) break
    const trimmed = trimElement(child, budget)
    if (trimmed !== undefined) kept.push(trimmed)
  }
  return kept
}

function trimList(nodes: readonly Element[], maxBudget: number): Element[] {
  return trimChildren(nodes, { remaining: maxBudget })
}
