/** Decorative occupant of the IM bots sidebar entry. */
import { IconPaperPlaneOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'

/**
 * Render the paper-plane glyph at the size the sidebar asks for; the sidebar owns the row's accessible label. The
 * glyph is the row's direct icon child, as on the other panel rows.
 * @param props - the sidebar's icon share: the requested edge and whether the panel is selected.
 * @returns the decorative icon.
 */
export function BotsIcon({ size }: PropsRuntime<'sidebar.panellist'>) {
  return <IconPaperPlaneOutlineRegular size={size} />
}
