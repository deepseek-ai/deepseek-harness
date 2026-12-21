/** Workspace CSS layout, sticky sidebar offsets, hover fences, and touch input sizes. */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const page = readFileSync(fileURLToPath(new URL('../src/client/PluginManagerPage.module.css', import.meta.url)), 'utf8')
const mine = readFileSync(fileURLToPath(new URL('../src/client/MyPluginsWorkspace.module.css', import.meta.url)), 'utf8')
const detail = readFileSync(fileURLToPath(new URL('../src/client/UnifiedPluginDetail.module.css', import.meta.url)), 'utf8')
const sessionSearch = readFileSync(fileURLToPath(new URL('../../ui-workspace/src/client/rows/WorkspaceBrowser.module.css', import.meta.url)), 'utf8')

function hoverStatesOutsideMedia(source: string): string[] {
  const rules = source.replace(/\/\*[\s\S]*?\*\//g, text => ' '.repeat(text.length))
  const stack: (string | null)[] = []
  const violations: string[] = []
  for (const token of rules.matchAll(/@media[^{]*\{|:hover|:focus-visible|\{|\}/g)) {
    const text = token[0]
    if (text === '}') { stack.pop(); continue }
    if (text === '{') { stack.push(null); continue }
    if (text.startsWith('@media')) { stack.push(text.slice(0, -1)); continue }
    const inHoverMedia = stack.some(frame => frame !== null && /hover:\s*hover/.test(frame))
    if (text === ':hover' && !inHoverMedia) violations.push(text)
    if (text === ':focus-visible' && inHoverMedia) violations.push(text)
  }
  return violations
}

describe('My Plugins workspace styles', () => {
  it('exposes the upper-left empty artwork backdrop without shifting the puzzle pieces', () => {
    const light = readFileSync(new URL('../src/client/assets/plugin-manager-empty-light.svg', import.meta.url), 'utf8')
    const dark = readFileSync(new URL('../src/client/assets/plugin-manager-empty-dark.svg', import.meta.url), 'utf8')
    expect(light).toContain('<path transform="translate(-6 0)" d="M13.5667 63.5171')
    expect(dark).toContain('<path transform="translate(-10 0)" d="M22 103')
    expect(light.match(/translate\(/g)).toHaveLength(1)
    expect(dark.match(/translate\(/g)).toHaveLength(1)
  })

  it('renders plugin entry names at 13px in 34px desktop rows without changing other text sizes', () => {
    const entry = mine.match(/^\.entry\s*\{([^}]+)\}/m)?.[1]
    const heading = mine.match(/^\.heading\s*\{([^}]+)\}/m)?.[1]
    const search = mine.match(/^\.searchInput\s*\{([^}]+)\}/m)?.[1]
    expect(entry).toContain('font-size: 13px;')
    expect(entry).toContain('padding: 5px 6px;')
    expect(entry).toContain('min-height: 34px;')
    expect(heading).toContain('font-size: 14px;')
    expect(search).toContain('font-size: 13px;')
  })

  it('uses 14px search spacing and a fixed 44px desktop detail inset without a fixed hero height', () => {
    const hero = detail.match(/^\.hero\s*\{([^}]+)\}/m)?.[1]
    const content = mine.match(/^\.content\s*\{([^}]+)\}/m)?.[1]
    const navigation = mine.match(/^\.navigation\s*\{([^}]+)\}/m)?.[1]
    expect(hero).toContain('align-items: start;')
    expect(hero).toContain('gap: 32px 64px;')
    expect(hero).not.toMatch(/(?:min-|max-)?height\s*:/)
    expect(mine).toContain('--mine-top-padding: 14px;')
    expect(mine).toContain('--mine-start-inset: 10px;')
    expect(mine).toContain('--mine-search-edge-inset: 4px;')
    expect(content).toContain('padding: 44px 40px 40px;')
    expect(mine).toContain('.workspace[data-compact] .content {\n  padding: 20px var(--plugin-market-inset, 20px) 40px;')
    expect(navigation).toContain('padding: var(--mine-top-padding)')
  })

  it('uses a 16px title-only header inset without changing tabbed header spacing and keeps action gaps at 12px', () => {
    const header = page.match(/^\.pageBody > \.pageBar\.pageBarWorkspace\s*\{([^}]+)\}/m)?.[1]
    const titleOnly = page.match(/^\.pageBody > \.pageBar\.pageBarWorkspace:not\(\.pageBarWithTabs\)\s*\{([^}]+)\}/m)?.[1]
    expect(header).toContain('padding-inline: var(--plugin-market-inset) 16px;')
    expect(header).toContain('--plugin-header-action-gap: 12px;')
    expect(titleOnly).toContain('padding-inline-start: 16px;')
    expect(page).toContain('--plugin-tab-inline-padding: 6px;')
  })

  it('matches the compact back button to the 32px search height without extra bar padding and retains the touch target', () => {
    const bar = mine.match(/^\.mobileBar\s*\{([^}]+)\}/m)?.[1]
    const back = mine.match(/^\.back\s*\{([^}]+)\}/m)?.[1]
    expect(bar).toContain('display: flex;')
    expect(bar).toContain('padding: 8px var(--plugin-market-inset, 20px);')
    expect(back).toContain('min-height: 32px;')
    expect(back).toContain('padding: 4px 8px;')
    expect(back).toContain('line-height: 20px;')
    expect(mine).toContain('@media (pointer: coarse) {\n  .back {\n    min-height: 44px;')
  })

  it('keeps symmetric sidebar insets while the scrollbar occupies the trailing inset', () => {
    const shell = mine.match(/^\.navigationShell\s*\{([^}]+)\}/m)?.[1]
    const navigation = mine.match(/^\.navigation\s*\{([^}]+)\}/m)?.[1]
    const search = mine.match(/^\.searchField\s*\{([^}]+)\}/m)?.[1]
    const group = mine.match(/^\.group\s*\{([^}]+)\}/m)?.[1]
    expect(shell).toContain('padding-inline: var(--mine-start-inset);')
    expect(navigation).toContain('margin-inline-end: calc(2px - var(--mine-start-inset));')
    expect(navigation).toContain('calc(var(--mine-start-inset) - var(--dsh-scrollbar-width) - 2px)')
    expect(navigation).toContain('scrollbar-gutter: stable;')
    expect(sessionSearch).toContain('calc(var(--dsh-sidebar-inline-padding) - var(--dsh-scrollbar-width) - 2px)')
    expect(search).toContain('width: calc(100% - 2 * var(--mine-search-edge-inset));')
    expect(group).toContain('width: 100%;')
    expect(mine).not.toContain('--mine-end-inset')
    expect(mine).toContain('.navigationShell[data-mobile] {\n  position: static;\n  padding-inline: 0;')
  })

  it('stacks source labels above wrapping values without row separators or code badges', () => {
    const facts = page.match(/^\.facts\s*\{([^}]+)\}/m)?.[1]
    const field = page.match(/^\.facts div\s*\{([^}]+)\}/m)?.[1]
    const label = page.match(/^\.facts dt\s*\{([^}]+)\}/m)?.[1]
    const value = page.match(/^\.facts dd\s*\{([^}]+)\}/m)?.[1]
    const code = page.match(/^\.facts code\s*\{([^}]+)\}/m)?.[1]
    expect(label).toContain('font-size: 12px;')
    expect(value).toContain('font-size: 12px;')
    expect(facts).toContain('flex-direction: column;')
    expect(facts).toContain('gap: 20px;')
    expect(field).toContain('flex-direction: column;')
    expect(field).toContain('gap: 6px;')
    expect(page).toContain('.versionInformation {\n  gap: 20px;')
    expect(field).not.toContain('border-bottom')
    expect(value).toContain('text-align: start;')
    expect(value).toContain('overflow-wrap: anywhere;')
    expect(code).toContain('background: none;')
    expect(code).toContain('font-size: inherit;')
  })

  it('keeps sidebar padding at 6px without transparent row borders and preserves installation highlight strokes', () => {
    const entry = mine.match(/^\.entry\s*\{([^}]+)\}/m)?.[1]
    expect(page).toContain('--plugin-mine-row-inset: var(--dsh-sidebar-row-padding, 6px);')
    expect(entry).not.toContain('border-inline:')
    expect(entry).toContain('padding: 5px 6px;')
    expect(mine).toContain('box-shadow: inset 0 0 0 2px')
  })

  it('keeps 12px between the version information heading and check panel, and 32px around body separators', () => {
    expect(page).toContain('.versionOverview {')
    const overview = page.match(/^\.versionOverview\s*\{([^}]+)\}/m)?.[1]
    expect(overview).toContain('gap: 12px;')
    const title = page.match(/^\.versionSummaryTitle\s*\{([^}]+)\}/m)?.[1]
    const sub = page.match(/^\.versionSummarySub\s*\{([^}]+)\}/m)?.[1]
    expect(title).toContain('font-size: 13px;')
    expect(sub).toContain('font-size: 12px;')
    const section = detail.match(/^\.section\s*\{([^}]+)\}/m)?.[1]
    const components = detail.match(/^\.components\s*\{([^}]+)\}/m)?.[1]
    expect(section).toContain('margin-bottom: 32px;')
    expect(components).toContain('margin-top: 32px;')
    expect(components).toContain('padding-top: 32px;')
  })

  it('keeps 56px navigation spacing and a 64px desktop metadata gutter', () => {
    const navigation = detail.match(/^\.sectionNavigation\s*\{([^}]+)\}/m)?.[1]
    const columns = detail.match(/^\.columns\s*\{([^}]+)\}/m)?.[1]
    expect(navigation).toContain('margin-top: 56px;')
    expect(columns).toContain('margin-top: 32px;')
    expect(columns).toContain('gap: 32px 64px;')
    expect(columns).toContain('grid-template-columns: minmax(0, 1fr) 260px;')
  })

  it('places narrow version-panel actions below the text with a CSS container query', () => {
    expect(page).toContain('container-name: plugin-version-panel;')
    expect(page).toContain('@container plugin-version-panel (max-width: 320px)')
    expect(page).toContain('.versionSummary > .versionSummaryEnd {')
    expect(page).toContain('grid-column: 2;\n    grid-row: 2;')
    expect(page).toContain('justify-self: start;')
    expect(page).toContain('column-gap: 10px;')
    expect(page).toContain('gap: 6px;')
    const sub = page.match(/^\.versionSummarySub\s*\{([^}]+)\}/m)?.[1]
    const end = page.match(/^\.versionSummaryEnd\s*\{([^}]+)\}/m)?.[1]
    expect(sub).toContain('color: var(--dsw-alias-label-tertiary);')
    expect(end).toContain('color: var(--dsw-alias-label-tertiary);')
    expect(end).toContain('font-size: 12px;')
    expect(end).toContain('line-height: 18px;')
  })

  it('scrolls long desktop metadata with the page instead of inside the rail', () => {
    const rail = detail.match(/^\.rail\s*\{([^}]+)\}/m)?.[1]
    expect(rail).toContain('position: static;')
    expect(rail).not.toContain('position: sticky;')
    expect(rail).not.toContain('max-height:')
    expect(rail).not.toContain('overflow-y:')
    const compact = detail.match(/^\.columns\[data-compact='true'\] \.rail\s*\{([^}]+)\}/m)?.[1]
    expect(compact).toContain('position: static;')
  })

  it('keeps the metadata rail vertical with 20px spacing', () => {
    const rail = detail.match(/^\.rail\s*\{([^}]+)\}/m)?.[1]
    expect(rail).toContain('gap: 20px;')
    expect(rail).toContain('flex-direction: column;')
  })

  it('draws the header separator only once and keeps image skeletons inside their own icon box', () => {
    const workspace = mine.match(/\.workspace\s*\{([^}]+)\}/)?.[1]
    expect(workspace).not.toContain('border-top:')
    expect(page).toContain('border-bottom: 0.5px solid var(--dsw-alias-border-l3);')
    const pending = mine.match(/\.icon\[data-icon-loading\] img\s*\{([^}]+)\}/)?.[1]
    expect(pending).toContain('visibility: hidden;')
    const icon = mine.match(/\.iconSkeleton\s*\{([^}]+)\}/)?.[1]
    for (const declaration of ['position: absolute;', 'width: 22px;', 'height: 22px;']) expect(icon).toContain(declaration)
  })

  it('reserves the preview frame and hides only the pending image behind its skeleton', () => {
    expect(detail).toContain('aspect-ratio: 16 / 9;')
    expect(detail).toContain('.previewStage[data-preview-loading] > img')
    expect(detail).not.toContain('.previewExpandedStage')
    const skeleton = detail.match(/\.previewSkeleton\s*\{([^}]+)\}/)?.[1]
    expect(skeleton).toContain('position: absolute;')
    expect(skeleton).toContain('inset: 0;')
    expect(detail).not.toContain('cursor: zoom-in;')
    expect(detail).not.toContain('.previewModal')
  })

  it('centers theme-aware empty artwork above the title and hint at their own typography sizes', () => {
    const content = mine.match(/\.content\[data-empty\]\s*\{([^}]+)\}/)?.[1]
    const empty = mine.match(/\.empty\s*\{([^}]+)\}/)?.[1]
    expect(content).toContain('justify-content: center;')
    expect(content).toContain('padding-block: 24px;')
    expect(content).toContain('--mine-empty-offset:')
    expect(content).toContain('* 0.08')
    expect(content).toContain('padding-bottom: calc(24px + 2 * var(--mine-empty-offset));')
    expect(empty).toContain('align-items: center;')
    expect(empty).toContain('text-align: center;')
    const artwork = mine.match(/\.emptyArtwork\s*\{([^}]+)\}/)?.[1]
    const title = mine.match(/\.empty h2\s*\{([^}]+)\}/)?.[1]
    const hint = mine.match(/\.empty p\s*\{([^}]+)\}/)?.[1]
    for (const declaration of ['width: 120px;', 'height: 120px;', 'margin-bottom: 12px;', 'center / contain no-repeat']) {
      expect(artwork).toContain(declaration)
    }
    expect(artwork).toContain("url('./assets/plugin-manager-empty-light.svg')")
    expect(mine).toContain(".emptyArtwork[data-color-scheme='dark']")
    expect(mine).toContain("background-image: url('./assets/plugin-manager-empty-dark.svg');")
    for (const declaration of ['margin: 0;', 'font-size: 16px;', 'line-height: 24px;', 'font-weight: 500;']) {
      expect(title).toContain(declaration)
    }
    for (const declaration of ['margin: 8px 0 0;', 'font-size: 14px;', 'line-height: 20px;']) {
      expect(hint).toContain(declaration)
    }
  })

  it('shares the macOS chrome row instead of reserving the titlebar clearance, and clears collapsed controls inline', () => {
    expect(page).toContain(":global([data-platform='darwin']) .pageBody > .pageBar.pageBarWorkspace > .pageHead {")
    expect(page).toContain('--plugin-header-compact-height: 52px;')
    expect(page).toContain('padding-inline-start: calc(var(--dsh-frame-leading-clearance, 0px) + 8px);')
    // The workspace header keeps no titlebar clearance on macOS; the base entry-page rule still owns it.
    const macHead = page.match(
      /:global\(\[data-platform='darwin'\]\) \.pageBody > \.pageBar\.pageBarWorkspace > \.pageHead \{([^}]+)\}/,
    )?.[1]
    expect(macHead).toContain('padding-top: 8px;')
    expect(macHead).toContain('padding-bottom: 8px;')
    expect(macHead).not.toContain('frame-top-clearance')
  })

  it('sizes navigation and empty details from the plugin page below the header and divider', () => {
    expect(page).toContain('--plugin-page-content-max: 960px')
    expect(page).toContain('container: plugin-page / size;')
    expect(page).toContain('min-height: var(--plugin-header-compact-height);')
    expect(mine).toContain('--mine-top-offset: calc(var(--plugin-header-compact-height) + 1px)')
    expect(mine).toContain('--mine-available-height: max(0px, calc(100cqh - var(--mine-top-offset)))')
    expect(mine).toContain('top: var(--mine-top-offset)')
    expect(mine).toContain('  height: var(--mine-available-height);')
    expect(mine).toContain('min-height: var(--mine-available-height);')
    expect(mine).not.toContain('100dvh')
    expect(mine).toContain('overflow-y: auto')
  })

  it('shares session-sidebar search borders, typography, and clear control geometry with 16px touch floor', () => {
    for (const declaration of [
      'height: 32px;',
      'border: 0.5px solid var(--dsw-alias-border-l4);',
      'border-radius: var(--dsw-radius-md);',
      'background: transparent;',
      'font-size: 13px;',
      'line-height: 18px;',
      'color: var(--dsw-alias-label-primary);',
      'width: 24px;',
      'height: 24px;',
    ]) {
      expect(mine).toContain(declaration)
      expect(sessionSearch).toContain(declaration.replace(/;$/, ''))
    }
    expect(mine).toContain('@media (pointer: coarse)')
    expect(mine).toContain('font-size: 16px;')
  })

  it('fences all hover selectors behind pointer hover capability and keeps focus rings outside', () => {
    expect(hoverStatesOutsideMedia(mine)).toEqual([])
    expect(hoverStatesOutsideMedia(detail)).toEqual([])
  })

  it('uses font-weight 500 or lower across workspace stylesheets', () => {
    for (const css of [mine, detail]) {
      const weights = [...css.matchAll(/font-weight:\s*(\d+)/g)].map(match => Number(match[1]))
      for (const weight of weights) expect(weight).toBeLessThanOrEqual(500)
    }
  })

  it('uses a 44px touch action target floor under coarse pointers in UnifiedPluginDetail', () => {
    expect(detail).toContain('@media (pointer: coarse)')
    expect(detail).toContain('--plugin-action-height: 44px')
  })

  it('truncates row titles before the toggle and keeps disabled toggles visible without an opaque mask', () => {
    expect(mine).toContain('.entryRow[data-toggle]:hover .entryTitle')
    expect(mine).toContain('.entryRow[data-toggle]:focus-within .entryTitle')
    expect(mine).toContain('.entryRow[data-toggle-disabled] .entryTitle')
    expect(mine).toContain('.entryRow[data-toggle-disabled] .rowToggle')
    expect(mine).toContain('.entryRow[data-toggle-disabled] .updateDot')
    expect(mine).not.toContain('--mine-row-overlay')
  })

  it('uses unclipped underline top-level tabs and caps contributed tab content width', () => {
    const pageTabs = page.match(/^\.pageBarWorkspace \.pageTabs\s*\{([^}]+)\}/m)?.[1]
    const pageTabList = page.match(/^\.pageBarWorkspace \.pageTabList\s*\{([^}]+)\}/m)?.[1]
    expect(page).toContain('.page > .pageBody:has(> .myWorkspace, > .tabPanel, > .tabPage)')
    expect(page).toContain('.pageBody > .tabPanel,')
    expect(page).toContain('max-width: calc(var(--plugin-page-content-max) + 2 * var(--plugin-market-inset));')
    expect(page).toContain('.pageTabList button[role=\'tab\']')
    expect(pageTabs).not.toContain('overflow-x:')
    expect(pageTabList).toContain('height: 36px;')
    expect(pageTabList).toContain('margin-inline: calc(-1 * var(--plugin-tab-inline-padding)) 0;')
    expect(page).toContain('inset: auto 0 -8px;')
    expect(page).toContain('border-bottom: 2px solid transparent;')
    expect(page).toContain('border-bottom-color: var(--dsw-alias-label-primary);')
  })
})
