/**
 * Keep navigator factories mounted across preview states so loading and errors preserve focus and scroll
 * position. Preview-only updates must leave their props stable.
 * @see [Navigation](../../README.md#navigation)
 */
import { memo } from 'react'
import type { ReactNode } from 'react'
import type { PropsRenderFactories, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-files/client'
import type { ContextMenuTriggerProps } from '@deepseek-ai/dsh-client-ui-context-menu/client'
import { PathLabel } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { EditNotice, type EditNoticeProps } from './EditNotices.tsx'
import css from './TextPreview.module.css'

/** The inputs both navigator Factory positions render from. */
type NavigatorSeatProps = Pick<PropsRuntime<'sidebar.right.pane.tab'>, 'useTabInfo'> & PropsRenderFactories & {
  readonly onNavigate: (address: string) => void
}

/** The workspace navigator after the preview's content. */
const NavigatorSeat = memo(function NavigatorSeat({ useTabInfo, renderFactorySlot, onNavigate }: NavigatorSeatProps): ReactNode {
  return renderFactorySlot('sidebar.files.navigator', { useTabInfo, page: false, onOpen: onNavigate })
})

/** The navigator's toggle at the header's end. */
const NavigatorToggleSeat = memo(function NavigatorToggleSeat(
  { useTabInfo, renderFactorySlot }: Omit<NavigatorSeatProps, 'onNavigate'>,
): ReactNode {
  return renderFactorySlot('sidebar.files.navigator.toggle', { useTabInfo })
})

/**
 * Props of {@link PreviewFrame}. `banner`, `tools`, `handoff`, and `children` are
 * ReactNode values passed between Components of this package; no slot owner
 * data or injected member carries them.
 */
export type PreviewFrameProps = NavigatorSeatProps & {
  /** The path the header shows. */
  readonly path: string
  /** Context menu handlers bound to the header path. */
  readonly pathTrigger: ContextMenuTriggerProps
  /** What the notices about an edited file show; they stand above {@link PreviewFrameProps.banner}. */
  readonly editNotice?: EditNoticeProps
  /** A notice above the header. */
  readonly banner?: ReactNode
  /** Controls between the path and the file handoff. */
  readonly tools?: ReactNode
  /** The contributions that hand the file to the Host, in the same position in every state, before the navigator toggle. */
  readonly handoff?: ReactNode
  /** The content before the navigator. */
  readonly children: ReactNode
  /** Data attributes forwarded to the root element. */
  readonly [attribute: `data-${string}`]: string | undefined
}

/**
 * The text preview's layout for every preview state.
 * @param props - the header and content parts, the navigator inputs, and the root's data attributes.
 * @returns the preview root.
 */
export function PreviewFrame({
  path, pathTrigger, editNotice, banner, tools, handoff, children, useTabInfo, renderFactorySlot, onNavigate, ...data
}: PreviewFrameProps): ReactNode {
  return (
    <div className={css.preview} {...data}>
      {editNotice !== undefined && <EditNotice {...editNotice} />}
      {banner}
      <div className={css.header}>
        <PathLabel path={path} className={css.path} data-textpreview-path {...pathTrigger} />
        {tools}
        <div className={css.externalActions}>{handoff}</div>
        <NavigatorToggleSeat useTabInfo={useTabInfo} renderFactorySlot={renderFactorySlot} />
      </div>
      <div className={css.content} data-textpreview-content>
        {children}
        <NavigatorSeat useTabInfo={useTabInfo} renderFactorySlot={renderFactorySlot} onNavigate={onNavigate} />
      </div>
    </div>
  )
}
