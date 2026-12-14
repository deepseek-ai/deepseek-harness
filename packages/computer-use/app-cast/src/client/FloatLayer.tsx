/** The application preview layer: each displayed capture in its own floating panel above the application. */
import type { ReactNode } from 'react'
import type { InjectFace, PropsLocale, PropsRenderSlots, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { CastLayerInjected } from './mount.ts'
import { Panel } from './Panel.tsx'
import css from './FloatLayer.module.css'

/** Props of the `shell.overlay` preview layer. */
export type FloatLayerProps = PropsRuntime<'shell.overlay'> & PropsLocale<'appCast'> & InjectFace<CastLayerInjected>
  & PropsRenderSlots<'app-cast.post-effect'>

function whole<T>(value: T): T {
  return value
}

/**
 * Draw one panel per displayed capture in a layer portalled to the document body, so the panels stack above the
 * application frame and the right Sidebar's floating panels. Panels keep their DOM order; raising one changes only
 * its stacking rank.
 * @param props Captures, panel records, the document portal, copy and the layer operations.
 * @returns The layer, or nothing while no capture is displayed.
 */
export function FloatLayer(props: FloatLayerProps): ReactNode {
  const { useWindows, useFloats, useDocumentPortal, renderSlot, t, raise,
    move, resize, dismiss, retry, openPermissions, attach, reducedMotion } = props
  const Portal = useDocumentPortal()
  const windows = useWindows(whole)
  const { bounds, panels } = useFloats(whole)
  const shown = panels.flatMap((panel) => {
    const state = windows.find(item => item.id === panel.id)
    return state === undefined ? [] : [{ panel, state }]
  })
  if (shown.length === 0) return null
  const stacking = panels.toSorted((a, b) => a.layer - b.layer)
  return (
    <Portal>
      <div className={css.layer}>
        {shown.map(({ panel, state }) => (
          <Panel key={panel.id} state={state} panel={panel} bounds={bounds} depth={stacking.indexOf(panel) + 1}
            {...{ renderSlot, t, raise, move, resize, dismiss, retry, openPermissions, attach, reducedMotion }} />
        ))}
      </div>
    </Portal>
  )
}
