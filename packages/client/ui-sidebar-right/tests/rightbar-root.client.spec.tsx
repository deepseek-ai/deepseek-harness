// @vitest-environment jsdom
/** The right column's root reports the frame width rule on its own, whichever Session views it renders. */
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { RightbarRoot } from '../src/client/shell/RightbarRoot.tsx'

type RootProps = Parameters<typeof RightbarRoot>[0]

afterEach(() => { cleanup() })

it('reports the automatic fullscreen rule of its frame width with no Session view mounted', () => {
  const reportAutoFullscreen = vi.fn<RootProps['reportAutoFullscreen']>()
  const props = {
    usePanelInfo: (selector: (info: { activePanelId: null }) => unknown) => selector({ activePanelId: null }),
    useViews: (selector: (views: readonly never[]) => unknown) => selector([]),
    mountView: () => () => {},
    reportAutoFullscreen,
    width: 420,
    canShow: true,
  } as never as Omit<RootProps, 'viewportWidth'>
  const view = render(<RightbarRoot {...props} viewportWidth={1440} />)
  expect(view.container.childElementCount).toBe(0)
  expect(reportAutoFullscreen.mock.calls).toEqual([[false]])
  view.rerender(<RightbarRoot {...props} viewportWidth={767} />)
  expect(reportAutoFullscreen.mock.calls).toEqual([[false], [true]])
  // The same rule at another width reports nothing new.
  view.rerender(<RightbarRoot {...props} viewportWidth={500} />)
  expect(reportAutoFullscreen.mock.calls).toEqual([[false], [true]])
  view.rerender(<RightbarRoot {...props} viewportWidth={768} />)
  expect(reportAutoFullscreen.mock.calls).toEqual([[false], [true], [false]])
})
