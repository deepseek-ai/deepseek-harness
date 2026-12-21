/** Linux window controls in the isolated preload world. */
import { ipcRenderer } from 'electron'
import { DESKTOP_IPC } from './ipc.ts'
import { resolveDesktopLocale } from './locale.ts'

/**
 * Mount controls over the welcome background or the shared workspace caption.
 * @param welcomeLocale - Fixed welcome locale, omitted for the live workspace.
 */
export function installLinuxCaption(welcomeLocale?: string): void {
  const workspace = welcomeLocale === undefined
  const mount = (): void => {
    const root = document.documentElement
    const host = document.createElement('div')
    host.dataset.windowControls = ''
    const shadow = host.attachShadow({ mode: 'open' })
    const sheet = new CSSStyleSheet()
    sheet.replaceSync(`
      :host { position: fixed; top: 0; right: 0; z-index: 1100; display: flex;
        height: var(--dsh-windows-titlebar-height, 40px); }
      :host-context(html[data-fullscreen]) { display: none; }
      :host-context(body[data-ds-dark-theme])::after {
        content: ''; position: fixed; inset: 0; pointer-events: none;
        border-radius: 8px;
        box-shadow: inset 0 0 0 1px rgb(255 255 255 / 7%);
      }
      :host([data-maximized])::after { display: none; }
      button { -webkit-app-region: no-drag; border: 0; background: transparent; color: var(--dsw-alias-label-primary);
        font: 16px system-ui; width: 44px; padding: 0; }
      button:hover { background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-border-l2)); }
      button:last-child:hover { color: white; background: #c42b1c; }
    `)
    shadow.adoptedStyleSheets = [sheet]
    const button = (glyph: string, click: () => void): HTMLButtonElement => {
      const control = document.createElement('button')
      control.type = 'button'
      control.textContent = glyph
      control.onmousedown = (event) => { event.preventDefault() }
      control.onclick = click
      shadow.append(control)
      return control
    }
    const minimize = button('−', () => { ipcRenderer.send(DESKTOP_IPC.linuxCaption, 'minimize') })
    const maximize = workspace ? button('□', () => { ipcRenderer.send(DESKTOP_IPC.linuxCaption, 'maximize') }) : undefined
    const close = button('×', () => { ipcRenderer.send(DESKTOP_IPC.linuxCaption, 'dismiss') })
    const label = (): void => {
      const { messages } = resolveDesktopLocale(welcomeLocale ?? root.lang)
      minimize.title = messages.minimizeWindow
      if (maximize) maximize.title = messages.toggleMaximize
      close.title = messages.closeWindow
      for (const control of shadow.querySelectorAll('button')) control.setAttribute('aria-label', control.title)
    }
    label()
    const observer = new MutationObserver(label)
    const onMaximized = (_event: Electron.IpcRendererEvent, maximized: boolean): void => {
      host.toggleAttribute('data-maximized', maximized)
    }
    if (workspace) {
      observer.observe(root, { attributes: true, attributeFilter: ['lang'] })
      ipcRenderer.on(DESKTOP_IPC.linuxMaximized, onMaximized)
    }
    document.body.append(host)
    window.addEventListener('pagehide', () => {
      if (workspace) ipcRenderer.off(DESKTOP_IPC.linuxMaximized, onMaximized)
      observer.disconnect()
      host.remove()
    }, { once: true })
  }
  if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', mount, { once: true })
  else mount()
}
