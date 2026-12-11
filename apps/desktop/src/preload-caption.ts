import { WINDOWS_TITLEBAR_HEIGHT } from './windows-layout.ts'
/** Workspace caption layout and menus for Windows and Linux. */
import { installLinuxCaption } from './linux-caption.ts'
import { syncWindowsAppearance } from './preload-windows.ts'
import { installCaptionMenu } from './preload-menu.ts'

/** Share the workspace menu and caption geometry while keeping native overlay colors on Windows. */
export function installWorkspaceCaption(): void {
  if (process.platform !== 'win32' && process.platform !== 'linux') return
  const mark = (): void => {
    const root = document.documentElement
    root.dataset.windowsTitlebar = ''
    root.style.setProperty('--dsh-windows-titlebar-height', `${WINDOWS_TITLEBAR_HEIGHT}px`)
  }
  // The root can be absent before the HTML parser creates it.
  if ((document.documentElement as HTMLElement | null) !== null) mark()
  const install = (): void => {
    mark()
    const menu = installCaptionMenu()
    const language = new MutationObserver(() => { menu.update() })
    language.observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] })
    window.addEventListener('pagehide', () => {
      language.disconnect()
      menu.dispose()
    }, { once: true })
    if (process.platform === 'linux') {
      installLinuxCaption()
      return
    }
    syncWindowsAppearance()
  }
  if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', install, { once: true })
  else install()
}
