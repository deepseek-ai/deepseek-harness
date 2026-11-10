import type { ContextMenuTriggerProps } from '@deepseek-ai/dsh-client-ui-context-menu/client'
import type { ReactNode } from 'react'
import type { RenderFactorySlot } from '@deepseek-ai/dsh-client-ui-slots'
import {
  IconApiOutlineRegular, IconBrowseOutlineRegular, IconCodeOutlineRegular, IconEditOutlineRegular, IconSearchOutlineRegular,
  IconSparkleRegular,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ToolCallOwnerProps, ToolTreeProps } from '../../contract/slots.ts'
import { readCardModel } from '../models/read-card-model.ts'
import { diffCardModel } from '../models/diff-card-model.ts'
import { searchCardModel } from '../models/search-card-model.ts'
import { terminalCardModel, terminalFailed } from '../models/terminal-card-model.ts'
import { webCardModel } from '../models/web-card-model.ts'
import { formatResultImage, toolRowModel, type ToolRowVariant } from '../models/tool-call-model.ts'
import { localizeAutoReviewDenial } from '../models/auto-review-denial.ts'
import { ToolRow } from '../components/ToolRow.tsx'

/** Variant leading icons (figma table); all glyphs render at 14 inside the 16px leading box. */
const VARIANT_ICONS: Record<ToolRowVariant, ReactNode> = {
  search: <IconSearchOutlineRegular size={14} />,
  read: <IconBrowseOutlineRegular size={14} />,
  bash: <IconApiOutlineRegular size={14} />,
  write: <IconEditOutlineRegular size={14} />,
  edit: <IconEditOutlineRegular size={14} />,
  code: <IconCodeOutlineRegular size={14} />,
  others: <IconSparkleRegular size={14} />,
}

/** Card props: the owner payload plus the render site's locale seat (plain prop). */
export type GenericToolCardProps = ToolCallOwnerProps & {
  t: ToolTreeProps['t']
  /** Bind the recorded file to the original Session. */
  getFileTriggerProps: (path: string) => ContextMenuTriggerProps
  /** The render site's Factory seat for the call's annotations; absent omits them. */
  renderFactorySlot?: RenderFactorySlot | undefined
}

/** @param props - current tool stage and locale. @returns its preparation or dispatched card. */
export function GenericToolCard({
  callId, toolName, block, cwd, home, openFile, getFileTriggerProps, inspect, useDisclosure, t, renderFactorySlot,
}: GenericToolCardProps) {
  const model = toolRowModel(toolName, block, cwd, home, image => formatResultImage(image, t))
  const autoReview = model.autoReviewDenial === null
    ? null
    : localizeAutoReviewDenial(model.autoReviewDenial, t)
  const terminal = terminalCardModel(block, cwd)
  const read = readCardModel(block, cwd, home)
  const diff = diffCardModel(block)
  const search = searchCardModel(block)
  const web = webCardModel(block)
  // A failing exit status is the terminal card's own error signal (the call
  // itself settles isError:false), surfaced through the row's error summary.
  const state = autoReview !== null ? autoReview.state
    : model.state === 'ok' && terminal !== null && terminalFailed(terminal)
      ? 'error'
      : model.state
  const singleFile = model.filePath !== undefined
  return (
    <ToolRow
      fileContextMenuProps={model.filePath === undefined ? undefined : getFileTriggerProps(model.filePath)}
      useDisclosure={useDisclosure}
      t={t}
      variant={model.variant}
      toolName={toolName}
      icon={VARIANT_ICONS[model.variant]}
      title={t(model.titleKey)}
      // A stopped row shows its summary in place of the arguments, as an
      // error row shows `errorSummary`.
      summary={autoReview?.state === 'stopped' ? autoReview.summary : model.summary}
      // Single-file tools never expose an args body — the path link is the only
      // args interaction. A card is not an args body: a read/write/edit row is
      // single-file AND carries a card, so the card expands under the path link.
      bodyRaw={singleFile || autoReview !== null ? null : model.bodyRaw}
      output={autoReview?.output ?? model.output}
      errorSummary={autoReview?.summary ?? model.errorSummary}
      terminal={terminal}
      diff={diff}
      read={read}
      search={search}
      web={web}
      state={state}
      filePath={model.filePath}
      onOpenFile={singleFile ? openFile : undefined}
      inspect={inspect}
      callId={callId}
      renderFactorySlot={renderFactorySlot}
    />
  )
}
