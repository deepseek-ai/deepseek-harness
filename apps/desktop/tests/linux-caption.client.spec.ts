// @vitest-environment jsdom
import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ipcRenderer } from 'electron'
import { DESKTOP_IPC } from '../src/ipc.ts'
import { installLinuxCaption } from '../src/linux-caption.ts'

vi.mock('electron', () => ({ ipcRenderer: Object.assign(new EventEmitter(), { send: vi.fn() }) }))

beforeEach(() => {
  vi.stubGlobal('CSSStyleSheet', class { replaceSync = vi.fn() })
  document.documentElement.lang = 'en'
})

afterEach(() => {
  window.dispatchEvent(new Event('pagehide'))
  document.documentElement.removeAttribute('lang')
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

function caption() {
  const host = document.querySelector('[data-window-controls]')!
  const buttons = [...host.shadowRoot!.querySelectorAll('button')]
  for (const button of buttons) {
    const down = new MouseEvent('mousedown', { cancelable: true })
    button.dispatchEvent(down)
    expect(down.defaultPrevented).toBe(true)
  }
  const labels = () => buttons.map(button => [button.title, button.getAttribute('aria-label')])
  return { host, buttons, labels }
}

it('offers only minimize and dismiss in the fixed welcome locale', () => {
  installLinuxCaption('zh-CN')
  const { buttons, labels } = caption()
  expect(labels()).toEqual([['最小化', '最小化'], ['关闭', '关闭']])
  for (const button of buttons) button.click()
  expect(vi.mocked(ipcRenderer.send).mock.calls).toEqual([[DESKTOP_IPC.linuxCaption, 'minimize'], [DESKTOP_IPC.linuxCaption, 'dismiss']])
  expect(ipcRenderer.listenerCount(DESKTOP_IPC.linuxMaximized)).toBe(0)
})

it('updates workspace labels and maximized state until pagehide', async () => {
  installLinuxCaption()
  const { host, buttons, labels } = caption()
  expect(labels()).toEqual([['Minimize', 'Minimize'], ['Maximize or restore', 'Maximize or restore'], ['Close', 'Close']])
  for (const button of buttons) button.click()
  expect(vi.mocked(ipcRenderer.send).mock.calls).toEqual(['minimize', 'maximize', 'dismiss'].map(action => [DESKTOP_IPC.linuxCaption, action]))
  document.documentElement.lang = 'zh-CN'
  await Promise.resolve()
  expect(labels()).toEqual([['最小化', '最小化'], ['最大化或还原', '最大化或还原'], ['关闭', '关闭']])
  for (const maximized of [true, false]) {
    ipcRenderer.emit(DESKTOP_IPC.linuxMaximized, {}, maximized)
    expect(host.hasAttribute('data-maximized')).toBe(maximized)
  }
  window.dispatchEvent(new Event('pagehide'))
  expect(host.isConnected).toBe(false)
  expect(ipcRenderer.listenerCount(DESKTOP_IPC.linuxMaximized)).toBe(0)
  document.documentElement.lang = 'en'
  await Promise.resolve()
  expect(buttons[0]!.title).toBe('最小化')
})
