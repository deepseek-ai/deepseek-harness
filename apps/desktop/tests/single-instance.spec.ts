import { describe, expect, it, vi } from 'vitest'
import { claimDesktopSingleInstance, type DesktopSingleInstanceApplication } from '../src/single-instance.ts'

describe('desktop single-instance ownership', () => {
  it('quits a second process without registering lifecycle work', () => {
    const quit = vi.fn()
    const on = vi.fn()
    const application = {
      requestSingleInstanceLock: () => false,
      quit,
      on,
    } satisfies DesktopSingleInstanceApplication

    expect(claimDesktopSingleInstance(application, vi.fn())).toBe(false)
    expect(quit).toHaveBeenCalledOnce()
    expect(on).not.toHaveBeenCalled()
  })

  it('routes a later launch to the primary process', () => {
    let secondInstance: Parameters<DesktopSingleInstanceApplication['on']>[1] | undefined
    const focus = vi.fn()
    const application = {
      requestSingleInstanceLock: vi.fn(() => true),
      quit: vi.fn(),
      on: vi.fn((_event: 'second-instance', listener: Parameters<DesktopSingleInstanceApplication['on']>[1]) => { secondInstance = listener }),
    } satisfies DesktopSingleInstanceApplication

    const launch = { appImagePath: '/old', appVersion: '1.0' }
    expect(claimDesktopSingleInstance(application, focus, launch)).toBe(true)
    expect(application.requestSingleInstanceLock).toHaveBeenCalledWith(launch)
    secondInstance?.({}, [], '/', { ...launch, appImagePath: '/new' })
    expect(focus).toHaveBeenCalledWith({ ...launch, appImagePath: '/new' })
    expect(focus).toHaveBeenCalledOnce()
  })
})
