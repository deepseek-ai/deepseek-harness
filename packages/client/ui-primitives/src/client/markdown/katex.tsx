/**
 * Parses only KaTeX output through DOMParser to preserve SVG and MathML attributes. Retry strict failures
 * in permissive mode before rendering an error. React 18 creates the assistive MathML elements in the HTML
 * namespace.
 * @see [Rendering agent output](../../../README.md#rendering-agent-output)
 */

import { createElement } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import katex from 'katex'
import type { KatexOptions } from 'katex'

/** KaTeX's parse-only entry, which its typings omit. */
interface ParsingKatex {
  /** Parse TeX source to a syntax tree, throwing KaTeX's `ParseError` for source that does not parse. */
  __parse(tex: string, options: KatexOptions): object
}

/** The KaTeX module including that entry. */
const parsingKatex = katex as typeof katex & ParsingKatex

/**
 * Convert one inline `style` attribute string into React's style object.
 * KaTeX emits only plain kebab-case declarations (no custom properties and no
 * nameless declarations), so camel-casing the property is the whole mapping.
 */
function styleObject(css: string): CSSProperties {
  const style: Record<string, string> = {}
  for (const declaration of css.split(';')) {
    const colon = declaration.indexOf(':')
    if (colon === -1) continue
    const name = declaration.slice(0, colon).trim()
    const key = name.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase())
    style[key] = declaration.slice(colon + 1).trim()
  }
  return style
}

/** Map one parsed DOM node onto a React element (text nodes pass through). */
function domToReact(node: ChildNode, key: number): ReactNode {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent
  /* v8 ignore next 2 -- KaTeX output holds only elements and text; other
     node kinds cannot appear in its serialized vocabulary. */
  if (node.nodeType !== Node.ELEMENT_NODE) return null
  const element = node as Element
  const props: Record<string, unknown> = { key }
  for (const attribute of element.attributes) {
    if (attribute.name === 'class') props['className'] = attribute.value
    else if (attribute.name === 'style') props['style'] = styleObject(attribute.value)
    else props[attribute.name] = attribute.value
  }
  const children = [...element.childNodes].map(domToReact)
  return children.length === 0
    ? createElement(element.localName, props)
    : createElement(element.localName, props, ...children)
}

/**
 * Whether KaTeX typesets TeX source without a parse error.
 * @param value - The TeX source.
 * @param displayMode - Display (block) versus inline rendering; some commands, such as `\tag`, parse in one only.
 * @returns `false` for source that {@link renderTexToReact} would render as an error.
 */
export function texParses(value: string, displayMode: boolean): boolean {
  try {
    // KaTeX's parse-only entry, which skips building the typeset tree.
    parsingKatex.__parse(value, { displayMode, strict: 'ignore' })
    return true
  } catch {
    return false
  }
}

/**
 * Render TeX source to React elements through KaTeX.
 * @param value - The TeX source (math node value; fenced `math` blocks append
 * their trailing newline to match the replaced pipeline's text extraction).
 * @param displayMode - Display (block) versus inline rendering.
 * @returns KaTeX's element tree, or the error span when the source does not
 * parse (colored with KaTeX's stock `errorColor`, matching rehype-katex).
 */
export function renderTexToReact(value: string, displayMode: boolean): ReactNode {
  let html: string
  try {
    html = katex.renderToString(value, { displayMode, throwOnError: true })
  } catch (error) {
    try {
      html = katex.renderToString(value, { displayMode, strict: 'ignore', throwOnError: false })
    } catch {
      // KaTeX renders ParseErrors itself under throwOnError: false; only its
      // internal errors reach here, so mirror rehype-katex's manual span.
      /* v8 ignore next 8 */
      return (
        <span
          className="katex-error"
          style={{ color: '#cc0000' }}
          title={String(error)}
        >
          {value}
        </span>
      )
    }
  }
  const parsed = new DOMParser().parseFromString(html, 'text/html')
  return [...parsed.body.childNodes].map(domToReact)
}
