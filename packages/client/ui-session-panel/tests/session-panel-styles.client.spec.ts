/**
 * The Session panel's stylesheet as CSS text. jsdom has no layout, so the
 * component suite cannot show that the dock probe is 1px wide exactly from
 * the gutter that holds the docked panel, or that marked rows get one
 * geometry; this reads the declarations and evaluates the docking ones for
 * gutters around that boundary. The reserve maximum the probe mirrors is read
 * from ui-conversation's stylesheet as well, so changing either declaration
 * alone fails. The environment row's own stylesheet is read for the rule
 * that keeps its edit button shown, together with the panel rule it overrides
 * and the order the package's stylesheets are installed in.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const css = readFileSync(fileURLToPath(new URL('../src/client/SessionPanel.module.css', import.meta.url)), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, ' ')
const conversationRootCss = readFileSync(
  fileURLToPath(new URL('../../ui-conversation/src/client/skeleton/ConversationRoot.module.css', import.meta.url)), 'utf8',
).replace(/\/\*[\s\S]*?\*\//g, ' ')
const environmentRowCss = readFileSync(fileURLToPath(new URL('../src/client/ProjectEnvironmentRow.module.css', import.meta.url)), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, ' ')
const projectRowCss = readFileSync(fileURLToPath(new URL('../src/client/ProjectRow.module.css', import.meta.url)), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, ' ')

/** The selector as a pattern that accepts any whitespace around its commas. */
const selectorPattern = (selector: string): string =>
  selector.split(',').map(part => part.trim().replace(/[.[\]():*+^$\\'=]/g, '\\$&')).join('\\s*,\\s*')

/** Parse one declaration block, with whitespace collapsed. */
function parseBlock(block: string): Record<string, string> {
  const entries = block.split(';').map(part => part.trim()).filter(Boolean).map((part): [string, string] => {
    const colon = part.indexOf(':')
    return [part.slice(0, colon).trim(), part.slice(colon + 1).replace(/\s+/g, ' ').replace(/\( /g, '(').replace(/ \)/g, ')').trim()]
  })
  return Object.fromEntries(entries)
}

/** Declarations of the rule with exactly this selector list, with whitespace collapsed. */
function declarationsOf(selector: string): Record<string, string> {
  const rule = new RegExp(`(?:^|[{}])\\s*${selectorPattern(selector)}\\s*\\{([^{}]*)\\}`).exec(css)
  if (rule === null) throw new Error(`SessionPanel.module.css has no \`${selector}\` rule`)
  return parseBlock(rule[1] ?? '')
}

/**
 * The rules whose selector list has this selector as one of its members, in source order.
 * @param selector - one complex selector.
 * @returns each rule's source offset and declarations.
 */
function rulesWith(selector: string): { at: number; declarations: Record<string, string> }[] {
  const pattern = new RegExp(`(?:^|[{},])\\s*${selectorPattern(selector)}\\s*(?:,[^{}]*)?\\{([^{}]*)\\}`, 'g')
  const rules = [...css.matchAll(pattern)].map((rule) => {
    const start = css.lastIndexOf('}', rule.index) + 1
    return { at: start, declarations: parseBlock(rule[1] ?? '') }
  })
  if (rules.length === 0) throw new Error(`SessionPanel.module.css has no rule listing \`${selector}\``)
  return rules
}

/** One custom-property value exactly as authored, with whitespace normalized around its tokens. */
function rawDeclaration(block: string, property: string): string {
  const start = block.indexOf(`${property}:`)
  if (start < 0 || block.indexOf(`${property}:`, start + 1) >= 0) throw new Error(`expected one \`${property}\` declaration`)
  let depth = 0
  let end = start + property.length + 1
  for (; end < block.length; end++) {
    const character = block[end]
    if (character === '(') depth++
    else if (character === ')') depth--
    else if (character === ';' && depth === 0) break
  }
  if (depth !== 0) throw new Error(`unbalanced \`${property}\` declaration`)
  return block.slice(start + property.length + 1, end).replace(/\s+/g, ' ').replace(/\(\s+/g, '(').replace(/\s+\)/g, ')').trim()
}

const px = (value: string | undefined): number => {
  const match = /^(-?\d+(?:\.\d+)?)px$/.exec(value ?? '')
  if (match === null) throw new Error(`not a px length: ${String(value)}`)
  return Number(match[1])
}

describe('SessionPanel.module.css docking geometry', () => {
  const metrics = declarationsOf(':global([data-conversation-content]), .panel, .dockProbe')
  const clear = px(metrics['--panel-clear'])
  const edge = px(metrics['--panel-edge'])
  const minWidth = px(metrics['--panel-min-width'])
  /** The reserve step for a reserve maximum, evaluated: clamped to 0..1px. */
  const reserveRoom = (reserveMax: number): number => Math.min(1, Math.max(0, (reserveMax - clear - edge - minWidth) * 10000000 + 1))
  /** The largest reserve the Conversation body can make (ui-conversation ConversationRoot.module.css), from its published width. */
  const bodyReserveMax = (viewportWidth: number, contentWidth: number): number =>
    viewportWidth - contentWidth - 16 - 16
  /**
   * Inline size of the Chat aside layer the probe queries: the frame's content width plus the end inset
   * its negative end margin reaches across. At rest the inset is the padding the frame leaves out;
   * during the entrance or exit the frame widens by the padding that is leaving while the magnitude of
   * that margin shrinks by the same amount.
   */
  const asideLayerWidth = (frameWidth: number, endMargin: number): number => frameWidth + endMargin
  /** CSS `round(nearest, width, 1px)` for a positive width: a halfway fraction goes toward positive infinity, as DOM clientWidth rounds. */
  const roundedToPixel = (width: number): number => Math.round(width)
  /** The same maximum recovered on the probe: 100cqw is the aside layer's width, rounded to whole pixels, less the same deductions. */
  const probeReserveMax = (layerWidth: number, contentWidth: number): number =>
    roundedToPixel(layerWidth) - contentWidth - 16 - 16
  const MAIN_PROBE = ":global([data-conversation-content]:not([data-conversation-variant='embedded'])) .dockProbe"

  it('derives the docked width and the dock probe from one set of metrics', () => {
    expect([clear, edge, minWidth]).toEqual([40, 8, 300])
    const panel = declarationsOf('.panel')
    expect(panel['right']).toBe('var(--panel-edge)')
    expect(panel['width']).toBe(
      'clamp(var(--panel-min-width), calc(var(--dsh-chat-aside-gutter, 0px) - var(--panel-clear) - var(--panel-edge)), 360px)',
    )
    const probe = declarationsOf('.dockProbe')
    expect(probe['width']).toBe(
      'max(calc(var(--dsh-chat-aside-gutter, 0px) - var(--panel-clear) - var(--panel-edge) - var(--panel-min-width) + 1px),'
      + ' var(--dsh-session-panel-reserve-room))',
    )
    expect(probe['max-width']).toBe('1px')
  })

  it('mirrors the reserve maximum ui-conversation declares, replacing only its published inputs', () => {
    const body = new RegExp('(?:^|})\\s*\\.body\\s*\\{([^{}]*)\\}').exec(conversationRootCss)
    if (body === null) throw new Error('ConversationRoot.module.css has no `.body` rule')
    const maximum = rawDeclaration(body[1] ?? '', '--dsh-chat-end-reserve-max')
    expect(maximum.startsWith('calc(') && maximum.endsWith(')')).toBe(true)
    // The probe repeats the body's own expression, with each input the body keeps to itself replaced by what the aside inherits.
    const publishedInputs = new Map([
      ['var(--dsh-conversation-viewport-width)', 'round(nearest, 100cqw, 1px)'],
      ['var(--dsh-chat-content-width-resolved)', 'var(--dsh-chat-content-width, 0px)'],
      ['var(--dsh-composer-side-clearance)', 'var(--dsh-composer-side-clearance, 16px)'],
    ])
    let inherited = maximum.slice('calc('.length, -1)
    for (const [published, local] of publishedInputs) {
      expect(inherited.split(published)).toHaveLength(2)
      inherited = inherited.replace(published, local)
    }
    // What follows the maximum is the panel's own share and the step; its three lengths come from the metrics rule above.
    const panelShare = Object.keys(metrics).filter(name => name.startsWith('--panel-')).map(name => `var(${name})`)
    expect(panelShare).toHaveLength(3)
    expect(declarationsOf(MAIN_PROBE)['--dsh-session-panel-reserve-room']).toBe(
      `clamp(0px, calc((${inherited} - ${panelShare.join(' - ')}) * 10000000 + 1px), 1px)`,
    )
    // The probe is the only declaration of the step. Nothing publishes it from the
    // Conversation body or resets it in the message flow, so flipping it restyles the probe alone.
    expect(css.match(/--dsh-session-panel-reserve-room:/g)).toHaveLength(1)
    expect(css).not.toContain('--dsh-chat-end-reserve-max')
    expect(css.replace(/\s+/g, ' ')).toContain(
      "@property --dsh-session-panel-reserve-room { syntax: '<length>'; inherits: false; initial-value: 0px; }",
    )
  })

  it('keeps the probe step at its registered initial value in an embedded Conversation and outside one', () => {
    // A wide embedded frame satisfies the bare width comparison, so the gate is the main-occurrence marker alone.
    expect(probeReserveMax(1200, 720)).toBeGreaterThan(clear + edge + minWidth)
    // The sole declaration selects the probe only under a body that is not the embedded variant; every other
    // probe keeps the registered initial 0px, and only the gutter term can then give it room.
    expect(MAIN_PROBE).toContain(":not([data-conversation-variant='embedded'])")
    expect(css.replace(/\s+/g, ' ')).toContain("@property --dsh-session-panel-reserve-room { syntax: '<length>'; inherits: false; initial-value: 0px; }")
    const embeddedProbeWidth = (gutter: number): number => Math.min(1, Math.max(0, gutter - clear - edge - minWidth + 1, 0))
    expect([embeddedProbeWidth(0), embeddedProbeWidth(347), embeddedProbeWidth(348), embeddedProbeWidth(1200)]).toEqual([0, 0, 1, 1])
  })

  it('matches the body\'s reserve maximum across the threshold, at fractional widths, and under an inset', () => {
    // Boundary: 380px of slack between the viewport and the column is the first that covers the 348px gutter plus
    // the body's 32px of composer overhead. Below it both derivations stay at 0; from it on both give 1px.
    const slack = (spare: number): [number, number] =>
      [reserveRoom(bodyReserveMax(1000 + spare, 1000)), reserveRoom(probeReserveMax(asideLayerWidth(1000, 0), 1000) + spare)]
    expect([379, 380, 381].map(slack)).toEqual([[0, 0], [1, 1], [1, 1]])
    // Halfway fractions round up as DOM clientWidth does: an unrounded clientWidth of 1259.5px is published as
    // 1260px and leaves exactly the 348px that covers the gutter. Without the rounding the step would miss by half a pixel.
    expect([1259.49, 1259.5, 1259.51].map(roundedToPixel)).toEqual([1259, 1260, 1260])
    expect(reserveRoom(probeReserveMax(1259.5, 880))).toBe(1)
    expect(reserveRoom(1259.5 - 880 - 16 - 16)).toBe(0)
    // At rest the unrounded clientWidth is the frame's content width plus the inset the negative margin reaches
    // across, and the body publishes the value rounded to a whole pixel.
    for (const contentWidth of [680, 720, 880]) {
      for (const inset of [0, 24, 348, 696]) {
        for (let whole = contentWidth + 370; whole <= contentWidth + 390; whole++) {
          for (const fraction of [0, 0.25, 0.49, 0.5, 0.51, 0.75]) {
            const unrounded = whole + fraction
            const layer = asideLayerWidth(unrounded - inset, inset)
            expect(layer).toBeCloseTo(unrounded, 9)
            const onProbe = reserveRoom(probeReserveMax(layer, contentWidth))
            expect(onProbe).toBe(reserveRoom(bodyReserveMax(roundedToPixel(unrounded), contentWidth)))
          }
        }
      }
    }
  })

  it('reads one reserve step throughout the entrance and exit, when the frame widens while the negative end margin shrinks', () => {
    // The fixed-column product geometry: a 1121px scrollport, a 720px column, and 295px of padding while the body makes room.
    const viewport = 1121
    const contentWidth = 720
    const restingInset = 295
    expect(asideLayerWidth(viewport - restingInset, restingInset)).toBe(viewport)
    // Padding on the scrollport and the margin on the layer share duration and curve; these are samples of the
    // padding on its way out (exit) or back in (entrance), with the frame and the margin magnitude moving together.
    for (const padding of [295, 286.642, 251.074, 176.764, 104.401, 58.998, 31.189, 14.339, 4.914, 0]) {
      const layer = asideLayerWidth(viewport - padding, padding)
      expect(layer).toBeCloseTo(viewport, 9)
      expect(reserveRoom(probeReserveMax(layer, contentWidth))).toBe(1)
    }
    // The frame alone narrows past the threshold well before the motion ends; the layer does not.
    expect(reserveRoom(probeReserveMax(viewport - 58.998, contentWidth))).toBe(0)
    // Where the body's largest reserve cannot cover the gutter, the step stays at 0.
    expect(reserveRoom(probeReserveMax(asideLayerWidth(1121, 0), 880))).toBe(0)
  })

  it('makes the probe 1px wide exactly from the gutter that holds the panel at its minimum width', () => {
    // The declarations above, evaluated: a width below 0 is used as 0, and max-width caps the probe at 1px.
    const probeWidth = (gutter: number, reserveMax = 0): number =>
      Math.min(1, Math.max(0, gutter - clear - edge - minWidth + 1, reserveRoom(reserveMax)))
    const dockedWidth = (gutter: number): number => Math.min(360, Math.max(minWidth, gutter - clear - edge))
    expect([probeWidth(0), probeWidth(347), probeWidth(347.5), probeWidth(348), probeWidth(900)]).toEqual([0, 0, 0.5, 1, 1])
    // At the first gutter that docks, the panel is at its minimum width and keeps both clearances.
    expect(dockedWidth(348)).toBe(minWidth)
    expect(348 - dockedWidth(348) - edge).toBe(clear)
    expect([dockedWidth(377), dockedWidth(500)]).toEqual([329, 360])
  })

  it('gives the probe room as well from the largest end reserve that covers the gutter, whatever the gutter is', () => {
    const probeWidth = (gutter: number, reserveMax: number): number =>
      Math.min(1, Math.max(0, gutter - clear - edge - minWidth + 1, reserveRoom(reserveMax)))
    // A 260px gutter holds no panel, and the transcript can leave 348px: room. This term is a step at 348px, as the
    // body's end inset is, so the probe has room exactly where the body makes it.
    expect([probeWidth(260, 347), probeWidth(260, 347.96), probeWidth(260, 348), probeWidth(260, 900)]).toEqual([0, 0, 1, 1])
    // The same answer once the transcript has made the 348px gutter, so making room does not change the decision.
    expect(probeWidth(348, 348)).toBe(1)
    // An embedded Chat View's body gives no reserve: only its gutter counts.
    expect([probeWidth(347, 0), probeWidth(348, 0)]).toEqual([0, 1])
  })

  it('asks the Conversation body for exactly the gutter that docks the panel while the probe carries the mark', () => {
    // One subject-compound :has() matches the body that contains the probe and sets the request there; the body
    // derives the end inset from it (ui-conversation's end reserve).
    const request = declarationsOf(':global([data-conversation-content]):has(.dockProbe[data-session-panel-reserve])')
    expect(request).toEqual({ '--dsh-chat-end-reserve': 'calc(var(--panel-clear) + var(--panel-edge) + var(--panel-min-width))' })
    expect(css.match(/--dsh-chat-end-reserve:/g)).toHaveLength(1)
  })

  it('reads the published composer and viewport heights in the panel box only, resetting them below it', () => {
    expect(declarationsOf('.panel')['max-height'])
      .toBe('calc(var(--dsh-conversation-viewport-height, 100dvh) - var(--dsh-composer-height, 152px) - 24px)')
    // The lengths the Conversation publishes for live layout, reset below the box that reads them.
    expect(declarationsOf('.panel > .section')).toEqual({
      '--dsh-composer-height': 'initial',
      '--dsh-conversation-viewport-height': 'initial',
      '--dsh-chat-end-inset': 'initial',
    })
    // Sections are the panel's only children, and no other rule in this sheet reads either measurement.
    expect(css.match(/var\(--dsh-(?:composer-height|conversation-viewport-height)/g)).toHaveLength(2)
  })

  it('keeps the probe out of sight, out of the layout flow, and away from the pointer', () => {
    expect(declarationsOf('.dockProbe')).toMatchObject({
      'position': 'absolute', 'height': '0', 'visibility': 'hidden', 'pointer-events': 'none',
    })
  })

  it('floats the overlay narrower than the docked panel, at the same edge inset', () => {
    expect(declarationsOf(".panel[data-session-panel='overlay']")['width']).toBe('min(280px, calc(100% - 2 * var(--panel-edge)))')
  })
})

describe('SessionPanel.module.css section reordering', () => {
  it('gives the drag handle the grab cursor and lays it over the end of the title row, while the title toggle handles collapse', () => {
    expect(declarationsOf('.head')).toMatchObject({ position: 'relative', '--section-fold-opacity': '0' })
    expect(declarationsOf('.headToggle')).toMatchObject({ cursor: 'pointer' })
    expect(declarationsOf('.headToggle::after')).toMatchObject({ position: 'absolute', inset: '0' })
    expect(declarationsOf('.section[data-section-collapsed] > .body')).toEqual({ display: 'none' })
    expect(declarationsOf('.headFoldIcon')).toMatchObject({ opacity: 'var(--section-fold-opacity)', 'pointer-events': 'none' })
    // Out of the row's flow: 2px in and 24px wide puts its center 14px from the row's end, the rows' More column.
    expect(declarationsOf('.grip')).toMatchObject({
      'position': 'absolute', 'top': '0', 'right': '2px', 'z-index': '1', 'width': '24px', 'height': '24px',
      'color': 'var(--dsw-alias-label-tertiary)', 'opacity': '0',
      'cursor': 'var(--section-grip-cursor)', 'pointer-events': 'var(--section-grip-pointer-events)',
    })
  })

  it('shows the handle in place of the trailing content on title-row hover and reveals the fold icon outside the handle', () => {
    expect(declarationsOf('.section[data-dragging] .grip')).toEqual({ opacity: '1' })
    // Hidden, not removed: the trailing content keeps its box, so the title beside it does not move.
    expect(declarationsOf('.section[data-dragging] > .head > .actions')).toEqual({ visibility: 'hidden' })
    // The pointer rules stay inside the hover media query, so a touch that latches hover shows no handle.
    // A title row without a handle, Environment's, keeps its trailing content on hover.
    const hover = [...css.matchAll(/@media \(hover: hover\) \{([\s\S]*?)\n\}/g)].map(block => block[1]).join('\n')
    expect(hover).toMatch(/\.head:hover > \.grip \{\s*opacity: var\(--section-grip-opacity\);/)
    expect(hover).toMatch(/\.head:hover:has\(> \.grip\) > \.actions \{\s*visibility: var\(--section-trailing-visibility\);/)
    expect(hover).toMatch(new RegExp(
      '\\.head:hover:not\\(:has\\(> \\.grip:hover\\)\\)'
      + ":not\\(:has\\(> \\.actions :where\\(button, a, \\[role='button'\\]\\):hover\\)\\) \\{\\s*--section-fold-opacity: 1;",
    ))
  })

  it('plays the entrance and the exit only on a panel that carries the mark', () => {
    const motion = '160ms cubic-bezier(0.4, 0, 0.2, 1)'
    expect(declarationsOf('.panel')['animation']).toBeUndefined()
    expect(declarationsOf(".panel[data-session-panel-motion='enter']")).toEqual({ animation: `dsh-session-panel-enter ${motion}` })
    // The exit holds its last frame until the panel is removed, and a leaving panel takes no presses.
    expect(declarationsOf(".panel[data-session-panel-motion='exit']")).toEqual({
      'animation': `dsh-session-panel-exit ${motion} forwards`, 'pointer-events': 'none',
    })
    // The moving mark stays the only signal; the scrollport and the aside layer watch the probe in their own
    // stylesheets, so this one publishes nothing on the Conversation body while the panel moves.
    expect(css).not.toContain('data-session-panel-moving')
    expect(css).not.toContain('--dsh-chat-end-reserve-transition')
    // The two keyframes mirror each other: transparent at the scrollport's end edge, the panel's own edge inset away,
    // so the slide never puts the panel past that edge.
    const frames = (name: string): string => (new RegExp(`@keyframes ${name} \\{([\\s\\S]*?)\\n\\}`).exec(css)?.[1] ?? '').replace(/\s+/g, ' ').trim()
    expect(frames('dsh-session-panel-enter'))
      .toBe('from { opacity: 0; transform: translateX(var(--panel-edge)); } to { opacity: 1; transform: translateX(0); }')
    expect(frames('dsh-session-panel-exit'))
      .toBe('from { opacity: 1; transform: translateX(0); } to { opacity: 0; transform: translateX(var(--panel-edge)); }')
  })

  it('dims the dragged section and draws the landing line on the edge of the section under the pointer', () => {
    expect(declarationsOf('.section')['position']).toBe('relative')
    expect(declarationsOf('.section[data-dragging]')).toEqual({ opacity: '0.5' })
    expect(declarationsOf('.section[data-drop-target]::after')).toMatchObject({
      'position': 'absolute', 'height': '2px', 'background': 'var(--dsw-alias-state-business-primary)', 'pointer-events': 'none',
    })
    expect(declarationsOf(".section[data-drop-target='before']::after")).toEqual({ top: '-1px' })
    expect(declarationsOf(".section[data-drop-target='after']::after")).toEqual({ bottom: '-2px' })
  })
})

describe('SessionPanel.module.css row rules', () => {
  /** A rule for marked row markup: `.panel :where(<row selector>)<tail>`. */
  const row = (inner: string, tail = ''): Record<string, string> => rulesWith(`.panel :where(${inner})${tail}`)[0]!.declarations
  /** Source offset of the first rule listing `.panel :where(<row selector>)<tail>`. */
  const rowAt = (inner: string, tail = ''): number => rulesWith(`.panel :where(${inner})${tail}`)[0]!.at

  it('lays a marked row out as one 28px line with the icon and the menu on fixed columns', () => {
    expect(row('[data-session-panel-row]')).toMatchObject({
      'display': 'flex', 'align-items': 'center', 'gap': '8px', 'min-height': '28px', 'padding': '0 6px',
    })
    expect(row("[data-session-panel-row] > [data-row-part='body']")).toMatchObject({ flex: '1 1 auto', height: '28px', gap: '8px' })
    // 6px of padding and half of the 16px box put the icon's center 14px from the row's start, and the menu's from its end.
    expect(row("[data-session-panel-row] [data-row-part='icon']")).toMatchObject({ width: '16px', height: '16px', flex: 'none' })
    expect(row("[data-session-panel-row] > [data-row-part='menu']")).toMatchObject({ 'width': '16px', 'justify-content': 'center' })
    expect(row("[data-session-panel-row] [data-row-part='content']")).toMatchObject({
      'overflow': 'hidden', 'text-overflow': 'ellipsis', 'white-space': 'nowrap',
    })
  })

  it('grows a row with a detail line and keeps the icon level with the first line', () => {
    const tall = "[data-session-panel-row] > [data-row-part='body']:has([data-row-part='detail'])"
    expect(row(tall)).toEqual({ 'align-items': 'flex-start', 'height': 'auto', 'padding': '4px 0' })
    expect(row(`${tall} > [data-row-part='icon']`)).toEqual({ height: '20px' })
    expect(row("[data-session-panel-row] [data-row-part='lines']")).toMatchObject({ 'display': 'flex', 'flex-direction': 'column', 'min-width': '0' })
    expect(row("[data-session-panel-row] [data-row-part='detail']")).toMatchObject({
      'color': 'var(--dsw-alias-label-tertiary)', 'font-size': '12px', 'line-height': '17px', 'text-overflow': 'ellipsis', 'white-space': 'nowrap',
    })
    // The two-line rules follow the one-line ones they adjust, since every rule for a part has the same specificity.
    expect(rowAt(tall)).toBeGreaterThan(rowAt("[data-session-panel-row] > button[data-row-part='body']"))
    expect(rowAt(`${tall} > [data-row-part='icon']`)).toBeGreaterThan(rowAt("[data-session-panel-row] [data-row-part='icon']"))
  })

  it('makes a button body the action of the whole row and rings the row when it has keyboard focus', () => {
    expect(row("[data-session-panel-row] > button[data-row-part='body']", '::after')).toMatchObject({ position: 'absolute', inset: '0' })
    expect(row("[data-session-panel-row] > [data-row-part='trailing'], [data-session-panel-row] > [data-row-part='menu']"))
      .toMatchObject({ 'position': 'relative', 'z-index': '1' })
    expect(row("[data-session-panel-row]:has(> button[data-row-part='body']:focus-visible)")['outline-offset']).toBe('-2px')
  })

  it('gives a plain button in the menu a 24px target and a tertiary glyph without a fill', () => {
    expect(row("[data-session-panel-row] > [data-row-part='menu']", ' button')).toMatchObject({
      width: '24px', height: '24px', margin: '-4px', background: 'transparent', color: 'var(--dsw-alias-label-tertiary)',
    })
  })

  it('highlights only a row with an action or a menu that renders something, and keeps an open menu and its row shown', () => {
    const menu = "> [data-row-part='menu']"
    const emptyFactory = '> [data-slot-factory]:only-child:empty'
    const interactive = "[data-session-panel-row]:hover:is(:has(> button[data-row-part='body']), "
      + `:has(${menu}:not(:empty)):not(:has(${menu} ${emptyFactory})))`
    expect(row(`[data-session-panel-row] ${menu}:is(:empty, :has(${emptyFactory}))`)).toEqual({ display: 'none' })
    // Only an open control in the menu part keeps the row highlighted; an expanded body button does not.
    expect(row("[data-session-panel-row]:has(> [data-row-part='menu'] [aria-expanded='true'])"))
      .toEqual({ background: 'var(--dsw-alias-interactive-bg-hover)' })
    expect(css).not.toMatch(/:has\(\[aria-expanded='true'\]\)\)\s*\{\s*background/)
    expect(row("[data-session-panel-row] > [data-row-part='menu']:has([aria-expanded='true'])")['opacity']).toBe('1')
    // Hover rules stay inside the hover media query, where the menu hides until the row is hovered or focused.
    const hover = [...css.matchAll(/@media \(hover: hover\) \{([\s\S]*?)\n\}/g)].map(block => block[1]).join('\n')
    const flatHover = hover.replace(/\s+/g, ' ').replace(/\( /g, '(').replace(/ \)/g, ')')
    expect(flatHover).toContain(`.panel :where(${interactive}), .fold:where(:hover) { background: var(--dsw-alias-interactive-bg-hover); }`)
    expect(hover).toMatch(/\[data-row-part='menu'\]\) \{\s*opacity: 0;/)
    expect(css.replace(/@media \(hover: hover\) \{[\s\S]*?\n\}/g, '')).not.toContain(':hover')
  })

  it('sets a fold control in the quiet type of the section counts with a 14px chevron, darker on hover and keyboard focus', () => {
    const fold = rulesWith('.fold').at(-1)!
    expect(fold.declarations).toEqual({
      'color': 'var(--dsw-alias-label-tertiary)', 'font': 'var(--dsw-font-xxs-12)', 'font-variant-numeric': 'tabular-nums',
    })
    const chevron = rulesWith(".fold :where([data-row-part='icon']) svg")[0]!
    expect(chevron.declarations).toEqual({ width: '14px', height: '14px' })
    expect(rulesWith('.fold:where(:has(> button:focus-visible))')[0]!.declarations).toEqual({ color: 'var(--dsw-alias-label-secondary)' })
    expect(rulesWith('.fold:where(:hover)').at(-1)!.declarations).toEqual({ color: 'var(--dsw-alias-label-secondary)' })
    // The fold rules follow the row rules they adjust, since every rule for a part has the same specificity.
    expect(fold.at).toBeGreaterThan(rowAt('[data-session-panel-row]'))
    expect(chevron.at).toBeGreaterThan(rowAt("[data-session-panel-row] [data-row-part='icon']", ' svg'))
  })

  it('lists the fold control by its own class in each row rule it needs, since a section of another package renders it', () => {
    // One rule per pair: the control gets the same declarations at the same specificity and order as a marked row,
    // without depending on the `.panel` ancestor.
    const pairs: [inner: string, tail: string, own: string][] = [
      ['[data-session-panel-row]', '', '.fold'],
      ["[data-session-panel-row] > [data-row-part='body']", '', ".fold > :where([data-row-part='body'])"],
      ["[data-session-panel-row] > button[data-row-part='body']", '', ".fold > :where(button[data-row-part='body'])"],
      ["[data-session-panel-row] > button[data-row-part='body']", '::after', ".fold > :where(button[data-row-part='body'])::after"],
      ["[data-session-panel-row] > button[data-row-part='body']:focus-visible", '', ".fold > :where(button[data-row-part='body']:focus-visible)"],
      ["[data-session-panel-row]:has(> button[data-row-part='body']:focus-visible)", '', ".fold:where(:has(> button[data-row-part='body']:focus-visible))"],
      ["[data-session-panel-row] [data-row-part='icon']", '', ".fold :where([data-row-part='icon'])"],
      ["[data-session-panel-row] [data-row-part='content']", '', ".fold :where([data-row-part='content'])"],
      ["[data-session-panel-row]:has(> button[data-row-part='body']:active)", '', ".fold:where(:has(> button[data-row-part='body']:active))"],
    ]
    for (const [inner, tail, own] of pairs) expect(rulesWith(own)[0]!.at).toBe(rowAt(inner, tail))
  })
})

describe('ActivitySection.module.css row geometry', () => {
  const activityCss = readFileSync(fileURLToPath(new URL('../src/client/ActivitySection.module.css', import.meta.url)), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')

  function activityRule(selector: string): string {
    const match = new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`).exec(activityCss)
    if (match === null) throw new Error(`ActivitySection.module.css has no ${selector} rule`)
    return match[1] ?? ''
  }

  it('lets presses on the decorative chevron and goto arrow reach the row button beneath them', () => {
    expect(activityRule('.chevron,\n.gotoIcon')).toMatch(/pointer-events:\s*none/)
    expect(activityRule('.chevronOpen')).toMatch(/transform:\s*rotate\(180deg\)/)
  })

  it('lifts row-end controls above the row body, drops an empty column, and passes presses through the fallback arrow', () => {
    expect(activityRule('.actions')).toMatch(/position:\s*relative;[\s\S]*z-index:\s*1;/)
    expect(activityRule('.actions:has(> [data-slot]:empty)')).toMatch(/display:\s*none/)
    expect(activityRule(".actions:has(> [data-slot] > [data-activity-action='goto'])")).toMatch(/pointer-events:\s*none/)
    const button = activityRule('.actions :where(button)')
    expect(button).toMatch(/width:\s*24px;[\s\S]*height:\s*24px;[\s\S]*margin:\s*-4px;/)
    expect(button).toMatch(/color:\s*var\(--dsw-alias-label-tertiary\)/)
  })

  it('keeps an activity row on one 28px line, with the stop target overhanging it', () => {
    expect(activityRule('.rowLine')).toMatch(/min-height:\s*28px/)
    expect(activityRule('.rowLine')).toMatch(/padding:\s*4px 6px/)
    expect(activityRule('.text')).toMatch(/line-height:\s*20px/)
    expect(activityRule('.stop')).toMatch(/height:\s*24px/)
    expect(activityRule('.stop')).toMatch(/margin:\s*-2px -4px/)
  })

  it('keeps the 28px line while the stop control is armed or failed, its pill filling the row padding', () => {
    const pill = activityRule('.stopArmed,\n.stopFailed')
    expect(pill).toMatch(/height:\s*20px/)
    expect(pill).toMatch(/margin:\s*0;/)
    expect(pill).toMatch(/padding:\s*0 6px/)
    expect(activityRule('.stopLabel')).toMatch(/line-height:\s*18px/)
  })

  it('ellipsizes long item names, aligns the fold toggle icon and label with rows above, and separates expanded content', () => {
    const text = activityRule('.text')
    expect(text).toMatch(/overflow:\s*hidden/)
    expect(text).toMatch(/text-overflow:\s*ellipsis/)
    expect(text).toMatch(/white-space:\s*nowrap/)
    expect(activityRule('.foldRow')).toMatch(/padding:\s*2px 6px 0/)
    expect(activityRule('.foldButton')).toMatch(/gap:\s*8px/)
    expect(activityRule('.foldButton')).toMatch(/background:\s*transparent/)
    expect(activityRule('.foldIcon')).toMatch(/width:\s*16px/)
    expect(activityRule('.foldIcon')).toMatch(/height:\s*16px/)
    expect(activityRule('.content')).toMatch(/margin-top:\s*2px/)
  })
})

describe('ProjectEnvironmentRow.module.css edit button', () => {
  it('keeps the row\'s menu part shown with a rule above the panel rule that hides a row menu until hover or focus', () => {
    const action = /(?:^|\*\/)\s*\[data-session-panel-environment\] > \.action\s*\{([^{}]*)\}/.exec(environmentRowCss)
    if (action === null) throw new Error('ProjectEnvironmentRow.module.css has no rule for the environment row\'s `.action`')
    expect(parseBlock(action[1] ?? '')).toEqual({ opacity: '1' })
    // The panel hides a row's menu part on a hovering device. `:where` adds nothing to `.panel`, so that rule has
    // the specificity of one class; the row attribute and the class outrank it whatever the stylesheet order.
    const hover = [...css.matchAll(/@media \(hover: hover\) \{([\s\S]*?)\n\}/g)].map(block => block[1]).join('\n')
    expect(hover).toMatch(/\n\s*\.panel :where\(\[data-session-panel-row\] > \[data-row-part='menu'\]\) \{\s*opacity: 0;\s*\}/)
  })
})

describe('ProjectRow.module.css tree line', () => {
  const projectRule = (selector: string): Record<string, string> => {
    const match = new RegExp(`(?:^|[{}])\\s*${selectorPattern(selector)}\\s*\\{([^{}]*)\\}`).exec(projectRowCss)
    if (match === null) throw new Error(`ProjectRow.module.css has no \`${selector}\` rule`)
    return parseBlock(match[1] ?? '')
  }

  it('indents child rows beside a single ::before trunk that turns across only on the last folder', () => {
    expect(projectRule('.child[data-session-panel-row]')).toEqual({
      'margin-inline-start': '20px',
      'padding-inline-start': '6px',
    })
    expect(projectRule('.child::before')).toMatchObject({
      'position': 'absolute',
      'inset-inline-start': '-7px',
      'top': '0',
      'bottom': '0',
      'border-inline-start': '1px solid var(--dsw-alias-border-l3)',
      'pointer-events': 'none',
    })
    expect(projectRule('.child.last::before')).toEqual({
      'bottom': 'auto',
      'box-sizing': 'border-box',
      'width': '7px',
      'height': '14.5px',
      'border-block-end': '1px solid var(--dsw-alias-border-l3)',
      'border-end-start-radius': 'var(--dsw-radius-xs)',
    })
    expect(projectRowCss).not.toContain('::after')
  })
})
