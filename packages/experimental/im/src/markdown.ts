/**
 * Unified GFM markdown parsing and element-tree expansion (`ctx.im.markdown`).
 *
 * Guarantees that element trees entering `im/publish` contain zero `<markdown>` nodes while preserving root
 * directives and tracking trailing unclosed fenced `<pre>` elements during streaming.
 */
import {
  isElement, isPhrasingContainer, normalize, splitDirectives,
  type Element, type Fragment, type Tag,
} from '@deepseek-ai/cordis-plugin-im-core'
import { fromMarkdown, fromMarkdownWithMeta, settledMarkdown } from '@deepseek-ai/cordis-plugin-im-markdown'
import type {
  ImExpandedContent, ImMarkdownApi, ImMarkdownParseOptions, ImParsedMarkdown,
} from './api.ts'

export type {
  ImExpandedContent, ImMarkdownApi, ImMarkdownParseOptions, ImParsedMarkdown,
} from './api.ts'

/**
 * Parse GFM markdown into Satori elements, honoring streaming strategy and unclosed-fence metadata.
 *
 * @param source - GFM markdown source string.
 * @param options - optional stream strategy and finality flags.
 * @returns parsed block elements plus `unclosedFence` when a streaming (`final: false`) fence is still open.
 */
export function parseMarkdown(source: string, options?: ImMarkdownParseOptions): ImParsedMarkdown {
  if (options?.strategy === 'append' && options.final === false) {
    const settled = settledMarkdown(source)
    return { elements: settled ? fromMarkdown(settled) : [] }
  }
  const { elements, trailingUnclosedFence } = fromMarkdownWithMeta(source)
  if (options?.final === false && trailingUnclosedFence) {
    const last = elements.at(-1)
    if (last?.type === 'pre') {
      return { elements, unclosedFence: last }
    }
  }
  return { elements }
}

/**
 * Strip root directives, normalize into `<message>`, and expand any legacy `<markdown>` elements so the output tree
 * never contains `<markdown>`.
 *
 * @param content - input fragment (optionally carrying root `<meta>` directives or legacy `<markdown>` nodes).
 * @param options - optional streaming strategy and finality flags applied to trailing `<markdown>` expansion.
 * @param seedUnclosedFences - optional pre-existing unclosed fence element references to preserve across normalization.
 * @returns normalized `<message>`, extracted directives, and unclosed fence references inside the returned tree.
 */
export function expandMarkdown(
  content: Fragment,
  options?: ImMarkdownParseOptions,
  seedUnclosedFences?: ReadonlySet<Element>,
): ImExpandedContent {
  const { content: stripped, directives } = splitDirectives(content)
  const initialTracked = seedUnclosedFences && seedUnclosedFences.size > 0 ? seedUnclosedFences : undefined
  const firstPass = normalizeTracking(stripped, initialTracked)
  if (!containsMarkdown(firstPass.root)) {
    return { content: firstPass.root, directives, unclosedFences: firstPass.remapped }
  }
  const tracked = new Set<Element>(firstPass.remapped)
  const expanded = expandNode(firstPass.root, firstPass.root.type, true, options, tracked)
  const finalPass = normalizeTracking(expanded, tracked.size > 0 ? tracked : undefined)
  return { content: finalPass.root, directives, unclosedFences: finalPass.remapped }
}

/** Default `ctx.im.markdown` implementation. */
export const markdownApi: ImMarkdownApi = {
  parse: (source, options) => parseMarkdown(source, options),
  expand: (content, options) => expandMarkdown(content, options),
}

function containsMarkdown(node: Element): boolean {
  if (node.type === 'markdown') return true
  for (const child of node.children) {
    if (containsMarkdown(child)) return true
  }
  return false
}

function expandNode(
  node: Element,
  containerTag: Tag,
  isTrailing: boolean,
  options: ImMarkdownParseOptions | undefined,
  tracked: Set<Element>,
): Element {
  const effectiveTag: Tag = node.type === 'fallback' || node.type === 'case' ? containerTag : node.type
  const children: Element[] = []
  const lastIndex = node.children.length - 1
  for (const [i, child] of node.children.entries()) {
    const childTrailing = isTrailing && i === lastIndex
    if (child.type === 'markdown') {
      const parsed = parseMarkdown(child.attrs.content, childTrailing ? options : { final: true })
      const single = parsed.elements.length === 1 ? parsed.elements[0] : undefined
      const replacement = isPhrasingContainer(effectiveTag) && single?.type === 'p'
        ? single.children
        : parsed.elements
      if (parsed.unclosedFence !== undefined) tracked.add(parsed.unclosedFence)
      children.push(...replacement)
    } else {
      children.push(expandNode(child, effectiveTag, childTrailing, options, tracked))
    }
  }
  const cloned: Element = {
    type: node.type,
    attrs: node.attrs,
    children,
    ...node.key === undefined ? {} : { key: node.key },
  } as Element
  if (tracked.has(node)) {
    tracked.delete(node)
    tracked.add(cloned)
  }
  return cloned
}

function normalizeTracking(
  content: unknown,
  tracked: ReadonlySet<Element> | undefined,
): { root: Element<'message'>; remapped: Set<Element> } {
  if (tracked === undefined) {
    return { root: normalize(content as Fragment), remapped: new Set() }
  }
  const savedKeys = new Map<string, string | undefined>()
  const marked = markTracked(content, tracked, savedKeys)
  const root = normalize(marked as Fragment)
  const remapped = new Set<Element>()
  restoreTracked(root, savedKeys, remapped)
  return { root, remapped }
}

function markTracked(
  value: unknown,
  tracked: ReadonlySet<Element>,
  savedKeys: Map<string, string | undefined>,
): unknown {
  if (Array.isArray(value)) {
    return value.map(item => markTracked(item, tracked, savedKeys))
  }
  if (!isElement(value)) return value
  const children = value.children.map(child => markTracked(child, tracked, savedKeys) as Element)
  if (tracked.has(value)) {
    const marker = `__dsh_im_unclosed_${savedKeys.size}__`
    savedKeys.set(marker, value.key)
    return { type: value.type, attrs: value.attrs, children, key: marker }
  }
  return {
    type: value.type,
    attrs: value.attrs,
    children,
    ...value.key === undefined ? {} : { key: value.key },
  }
}

function restoreTracked(
  node: Element,
  savedKeys: ReadonlyMap<string, string | undefined>,
  remapped: Set<Element>,
): void {
  if (node.key !== undefined && savedKeys.has(node.key)) {
    const original = savedKeys.get(node.key)
    if (original === undefined) delete node.key
    else node.key = original
    remapped.add(node)
  }
  for (const child of node.children) restoreTracked(child, savedKeys, remapped)
}
