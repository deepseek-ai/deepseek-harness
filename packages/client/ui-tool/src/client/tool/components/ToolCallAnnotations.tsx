/** Trailing annotation group of one Tool call's summary line. */
import type { ReactNode } from 'react'
import type { FactoryComponentPropsOf, RenderFactorySlot } from '@deepseek-ai/dsh-client-ui-slots'
import css from './ToolCallAnnotations.module.css'

/**
 * Render every `tool.call.annotation` entry for one call.
 * @param props - call identity and the declared child slot.
 * @returns the annotation group, empty when nothing is registered.
 */
export function ToolCallAnnotations({ callId, toolName, renderSlot }: FactoryComponentPropsOf<'tool.call.annotations'>) {
  return (
    <span className={css.annotations} data-tool-annotations="">
      {renderSlot('tool.call.annotation', { callId, toolName })}
    </span>
  )
}

/**
 * Place one call's annotation Factory when the caller has the Factory seat.
 * @param renderFactorySlot - the view's Factory seat; absent outside the renderer.
 * @param callId - annotated call.
 * @param toolName - wire Tool name.
 * @returns the occurrence, or null without a seat.
 */
export function toolCallAnnotations(
  renderFactorySlot: RenderFactorySlot | undefined,
  callId: string | undefined,
  toolName: string | undefined,
): ReactNode {
  if (renderFactorySlot === undefined || callId === undefined || toolName === undefined) return null
  return renderFactorySlot('tool.call.annotations', { callId, toolName })
}
