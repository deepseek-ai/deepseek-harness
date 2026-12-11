/** Linux window controls in the isolated preload world. */
import { ipcRenderer } from 'electron'
import { DESKTOP_IPC } from './ipc.ts'
import { resolveDesktopLocale } from './locale.ts'
import { WINDOWS_TITLEBAR_HEIGHT } from './windows-layout.ts'

/**
 * Mount controls over the welcome background or the shared workspace caption.
 * @param welcomeLocale - Fixed welcome locale, omitted for the live workspace.
 */
export function installLinuxCaption(welcomeLocale?: string): void {
  const workspace = welcomeLocale === undefined
  const mark = (): void => {
    if (!workspace) return
    document.documentElement.dataset.windowsTitlebar = ''
    document.documentElement.style.setProperty('--dsh-windows-titlebar-height', `${WINDOWS_TITLEBAR_HEIGHT}px`)
  }
  if ((document.documentElement as HTMLElement | null) !== null) mark()
  const mount = (): void => {
    mark()
    const root = document.documentElement
    const host = document.createElement('div')
    host.dataset.linuxCaption = ''
    const shadow = host.attachShadow({ mode: 'open' })
    const sheet = new CSSStyleSheet()
    sheet.replaceSync(`
      :host { position: fixed; top: 0; right: 0; z-index: 1100; display: flex;
        height: var(--dsh-windows-titlebar-height, 40px); -webkit-app-region: no-drag; }
      :host-context(html[data-fullscreen]) { display: none; }
      button { border: 0; background: transparent; color: var(--dsw-alias-label-primary);
        font: 16px system-ui; width: 44px; padding: 0; }
      button:hover { background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-border-l2)); }
      button:last-child:hover { color: white; background: #c42b1c; }
      button:first-child[data-menu] { position: fixed; top: 0; left: var(--dsh-windows-menu-start, 48px);
        height: var(--dsh-windows-titlebar-height); width: 32px; -webkit-app-region: no-drag; }
    `)
    shadow.adoptedStyleSheets = [sheet]
    const button = (glyph: string, click: (button: HTMLButtonElement) => void): HTMLButtonElement => {
      const control = document.createElement('button')
      control.type = 'button'
      control.textContent = glyph
      control.onclick = () => { click(control) }
      shadow.append(control)
      return control
    }
    const menu = workspace ? button('…', (control) => {
      const rect = control.getBoundingClientRect()
      void ipcRenderer.invoke(DESKTOP_IPC.windowsMenu, 'combined', rect.left, rect.bottom)
        .catch((error: unknown) => { console.error('Desktop menu failed', error) })
    }) : undefined
    if (menu) {
      menu.dataset.menu = ''
      menu.setAttribute('aria-haspopup', 'menu')
      menu.onmousedown = (event) => { event.preventDefault() }
    }
    const minimize = button('−', () => { ipcRenderer.send(DESKTOP_IPC.linuxCaption, 'minimize') })
    const maximize = workspace ? button('□', () => { ipcRenderer.send(DESKTOP_IPC.linuxCaption, 'maximize') }) : undefined
    const close = button('×', () => { ipcRenderer.send(DESKTOP_IPC.linuxCaption, 'dismiss') })
    const label = (): void => {
      const { messages } = resolveDesktopLocale(welcomeLocale ?? root.lang)
      if (menu) menu.title = messages.menuBar
      minimize.title = messages.minimizeWindow
      if (maximize) maximize.title = messages.toggleMaximize
      close.title = messages.closePage
      for (const control of shadow.querySelectorAll('button')) control.setAttribute('aria-label', control.title)
    }
    label()
    const observer = new MutationObserver(label)
    if (workspace) observer.observe(root, { attributes: true, attributeFilter: ['lang'] })
    document.body.append(host)
    window.addEventListener('pagehide', () => { observer.disconnect(); host.remove() }, { once: true })
  }
  if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', mount, { once: true })
  else mount()
}
