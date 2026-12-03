/**
 * Width-driven folding of the two rows above the changed files: the toolbar's controls into its More menu, and the
 * header's controls into their compact forms.
 */

/** Fold levels, from none to the deepest. In the toolbar, level 1 folds the line totals, expansion, side by side, and
 * wrapping; level 2 the test switch, with the progress label shortened to the bare count beside its ring; level 3
 * refresh. In the header, level 1 draws the labelled buttons as icons; level 2 hides the arrow between the branches;
 * level 3 hides the commit picker while it shows every commit. */
export const DEEPEST_FOLD = 3

/**
 * Read the fold level a toolbar shows.
 * @param inside - an element inside the toolbar, such as its More button.
 * @returns the level, or the deepest level outside a measured toolbar.
 */
export function foldOf(inside: Element): number {
  const level = Number.parseInt(inside.closest('[data-fold]')?.getAttribute('data-fold') ?? '', 10)
  return Number.isInteger(level) ? level : DEEPEST_FOLD
}

/**
 * Width the row's displayed items need on one line: each item but the spacer at its own width, and one column gap
 * between neighbours, the spacer included.
 * @param row - the toolbar row.
 * @param gap - its column gap in pixels.
 * @returns the width in pixels.
 */
function demand(row: HTMLElement, gap: number): number {
  let width = 0
  let items = 0
  for (const child of row.children) {
    const spacer = child.hasAttribute('data-fold-spacer')
    const own = spacer ? 0 : child.getBoundingClientRect().width
    if (!spacer && own === 0) continue
    width += own
    items += 1
  }
  return width + Math.max(0, items - 1) * gap
}

/** Whether the toolbar row's items fit on one line at the level it shows. */
function toolbarFits(row: HTMLElement): boolean {
  const style = getComputedStyle(row)
  const available = row.getBoundingClientRect().width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
  return demand(row, parseFloat(style.columnGap)) <= available
}

/** Width in pixels a name marked `data-fold-floor` keeps before the header folds a control: about thirteen characters. */
const NAME_FLOOR = 96

/**
 * Whether the header row fits at the level it shows: nothing reaches past its edge, and every name marked
 * `data-fold-floor` shows whole or at least {@link NAME_FLOOR} wide. The names shorten to make room, so the row's
 * items always add up to its width and the names' own widths tell a crowded row.
 */
function headerFits(row: HTMLElement): boolean {
  if (row.scrollWidth > row.clientWidth) return false
  for (const name of row.querySelectorAll<HTMLElement>('[data-fold-floor]')) {
    if (name.clientWidth < Math.min(name.scrollWidth, NAME_FLOOR)) return false
  }
  return true
}

/**
 * Keep a row on one line by setting an attribute to the shallowest level that fits, laying out each level
 * synchronously; the row's styles draw each level. Content, size, and font changes measure again.
 * @param row - the row; its children are observed for size changes.
 * @param attribute - the attribute that names the level.
 * @param fits - whether the row fits at the level the attribute names.
 * @returns Disconnect the observers and the font listener.
 */
function observeFold(row: HTMLElement, attribute: string, fits: (row: HTMLElement) => boolean): () => void {
  const resize = new ResizeObserver(() => { measure() })
  const measure = (): void => {
    // Items React adds after the first measure are observed too; observing an observed element again does nothing.
    for (const child of row.children) resize.observe(child)
    let level = 0
    for (; level < DEEPEST_FOLD; level += 1) {
      row.setAttribute(attribute, String(level))
      if (fits(row)) break
    }
    row.setAttribute(attribute, String(level))
  }
  resize.observe(row)
  const mutation = new MutationObserver(measure)
  mutation.observe(row, { subtree: true, childList: true, characterData: true })
  const fonts = document.fonts
  fonts.addEventListener('loadingdone', measure)
  measure()
  return () => {
    resize.disconnect()
    mutation.disconnect()
    fonts.removeEventListener('loadingdone', measure)
  }
}

/**
 * Keep the toolbar row on one line by its `data-fold`: its styles hide each level's items and show the More button.
 * @param row - the toolbar row; its children are the items, and the one with `data-fold-spacer` takes the slack.
 * @returns Disconnect the observers and the font listener.
 */
export function observeToolbarFold(row: HTMLElement): () => void {
  return observeFold(row, 'data-fold', toolbarFits)
}

/**
 * Keep the header row on one line by its `data-header-fold`: the names in it shorten first, down to the floor, and
 * then its styles draw each level's compact forms.
 * @param row - the header row; the texts with `data-fold-floor` are the names that shorten.
 * @returns Disconnect the observers and the font listener.
 */
export function observeHeaderFold(row: HTMLElement): () => void {
  return observeFold(row, 'data-header-fold', headerFits)
}
