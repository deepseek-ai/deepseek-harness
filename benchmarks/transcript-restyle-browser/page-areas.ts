/** Name the area of the page that each element belongs to, and the elements that an operation is meant to change. */
import type { ElementHandle, Page } from 'playwright'

/** Areas by the selector of their root. An element belongs to the closest one, and otherwise to the app shell. */
export const AREA_ROOTS = {
  'transcript': '[data-chat-flow]',
  'composer': '[data-composer-seat]',
  'conversation header': '[data-slot="conversation.header"]',
  'conversation shell': '[data-conversation-content]',
  'Session panel': '[data-session-panel]',
  'Session list': '[data-sidebar-list-area]',
  'left Sidebar': '[data-slot="sidebar"]',
  'right Sidebar': '[data-rightbar-col]',
  'dialog': '[role="dialog"]',
  'menu': '[role="menu"]',
  'icon sprite': '[data-dsh-icon-sprite]',
} as const
/** The names of all areas. */
export const AREAS = [...Object.keys(AREA_ROOTS) as (keyof typeof AREA_ROOTS)[], 'app shell'] as const
export type Area = typeof AREAS[number]

/** Elements that an operation is meant to change, besides the controls it presses and the element that loses focus. */
export interface MeantElements {
  /** These, with everything in them. */
  within?: string
  /** These, but not what is in them. */
  only?: string
  /** The rows of one Turn: that of the pressed control, or the first or last loaded one. */
  turn?: 'pressed' | 'first' | 'last'
}

/** One element of the page before an operation; its pseudo-elements and shadow tree have the same label. */
export interface Label {
  area: Area
  /** Whether the operation is meant to change it. */
  meant: boolean
  /** Tag and first class, for reports. */
  name: string
}

/**
 * Label every element of a page at rest. Those in <head> are not rendered and have no label.
 * @param page - the page.
 * @param meant - elements that the operation is meant to change.
 * @param pressed - controls that the operation presses or points at.
 * @returns labels by backend node id, which style trace events name.
 * @throws If the page changed meanwhile.
 */
export async function labelElements(page: Page, meant: MeantElements, pressed: ElementHandle[]): Promise<Map<number, Label>> {
  const elements = await page.evaluate(({ roots, meant: { within, only, turn }, pressed }) => {
    const changed = new Set<Node>(pressed)
    if (turn !== undefined) {
      const turns: Element[][] = [[]]
      for (const row of document.querySelectorAll('[data-chat-flow] [data-chat-flow-key]')) {
        if (row.parentElement!.closest('[data-chat-flow-key]') !== null) continue
        turns.at(-1)!.push(row)
        if (row.getAttribute('data-chat-flow-key')!.includes('turn-tail')) turns.push([])
      }
      const loaded = turns.filter(rows => rows.length > 0)
      const holdsPressed = (rows: Element[]): boolean => rows.some(row => pressed.some(control => row.contains(control)))
      const own = { pressed: loaded.find(holdsPressed), first: loaded[0], last: loaded.at(-1) }[turn]
      own?.forEach(row => changed.add(row))
    }
    const seen = new Map<Element | null, { area: string, meant: boolean }>()
    // Parents come first in document order.
    return [...document.querySelectorAll('html, body, body *')].map((element) => {
      const parent = seen.get(element.parentElement) ?? { area: 'app shell', meant: false }
      const label = {
        area: Object.entries(roots).find(([, selector]) => element.matches(selector))?.[0] ?? parent.area,
        meant: parent.meant || changed.has(element) || (within !== undefined && element.matches(within)),
      }
      seen.set(element, label)
      const itself = (only !== undefined && element.matches(only)) || (element === document.activeElement && element !== document.body)
      return { tag: element.localName, class: element.classList[0] ?? '', area: label.area, meant: label.meant || itself }
    })
  }, { roots: AREA_ROOTS, meant, pressed })

  const session = await page.context().newCDPSession(page)
  try {
    const { root } = await session.send('DOM.getDocument', { depth: -1, pierce: true })
    const labels = new Map<number, Label>()
    let index = 0
    const visit = (node: typeof root, host?: Label): void => {
      if (node.localName === 'head') {
        labels.set(node.backendNodeId, { area: 'app shell', meant: true, name: 'head' })
        return
      }
      let label = host
      if (host === undefined && node.nodeType === 1) {
        const element = elements[index++]
        if (element?.tag !== node.localName) throw new Error('the page changed while its elements were labelled')
        label = { area: element.area as Area, meant: element.meant, name: element.tag + element.class.replace(/^(?:_?[\w-]{6}_)?(?=.)/, '.') }
        for (const inner of [...node.pseudoElements ?? [], ...node.shadowRoots ?? []]) visit(inner, label)
      }
      if (label !== undefined) labels.set(node.backendNodeId, label)
      node.children?.forEach((child) => { visit(child, host) })
    }
    visit(root)
    if (index !== elements.length) throw new Error('the page changed while its elements were labelled')
    return labels
  } finally {
    await session.detach()
  }
}
