/** Desktop chrome for shipped-composition tests in Chromium, without a native Electron window. */
import type { Page } from 'playwright'
import { initialShortcutConfig } from '@deepseek-ai/dsh-client-shortcuts/protocol'

/**
 * Install the desktop platform markers and the preload capabilities they require before navigation.
 * @param page - A new Chromium page.
 * @param platform - The desktop layout to exercise.
 */
export async function installDesktopChrome(page: Page, platform: 'darwin' | 'win32'): Promise<void> {
  await page.addInitScript(({ value, snapshot }) => {
    Object.assign(window, { dshDesktop: { protocolVersion: 1,
      keyboard: { subscribe: () => () => {}, closeWindow: async () => {} },
      shortcuts: { get: async () => ({ ...snapshot, status: 'ready' }),
        subscribe: () => () => {}, recording: async () => {},
        edit: async () => ({ status: 'not-ready', snapshot }) },
    } })
    const mark = (): void => {
      document.documentElement.setAttribute('data-platform', value)
      if (value === 'win32') {
        document.documentElement.setAttribute('data-windows-titlebar', '')
        document.documentElement.style.setProperty('--dsh-windows-titlebar-height', '40px')
      }
    }
    if (document.documentElement === null) document.addEventListener('DOMContentLoaded', mark, { once: true })
    else mark()
  }, { value: platform, snapshot: initialShortcutConfig() })
}
