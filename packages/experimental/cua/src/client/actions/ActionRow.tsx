/** Computer Use action row: a localized action label over one logged `cua` call's arguments and result. */
import { useEffect, useMemo, useState } from 'react'
import {
  DisclosureRow, IconCursorOutlineRegular, IconInspectOutlineRegular, IconKeyboardOutlineRegular, IconScreenshotOutlineRegular,
  IconSparkleRegular, IconWindowOutlineRegular, TextShimmer,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { InjectFace, PropsLocale, PropsRenderFactories } from '@deepseek-ai/dsh-client-ui-slots'
import type { MessageImageLoader, MessageImageSource } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { ToolCallViewProps } from '@deepseek-ai/dsh-client-ui-tool/client'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import { cuaActionModel, type CuaActionDetail, type CuaActionKind, type CuaActionModel } from './action-model.ts'
import { keyChord, keyPlatformOf, modifiedLabel, type CuaKeyPlatform } from './key-notation.ts'
import type { NS } from './locales.ts'
import type { CuaTargetNames } from '../../target-names-types.ts'
import css from './ActionRow.module.css'

/** What the browser knows about the computer the Host controls. */
export interface CuaHostView {
  /** Operating system of the enabled provider; null until it is known, and for a provider without a keyboard notation. */
  platform: CuaKeyPlatform | null
}

/** Registrant-supplied observation behind the row's `useCuaHost` hook. */
export interface CuaActionRowFace {
  hooks: { cuaHost: SnapshotStore<CuaHostView> }
}

/** Keyed `cua` toolview props plus the action-row locale seat, the controlled computer's observation, and the image gallery Factory. */
export type CuaActionRowProps = ToolCallViewProps & PropsLocale<typeof NS> & InjectFace<CuaActionRowFace> & PropsRenderFactories

type StartedProps = Exclude<CuaActionRowProps, { phase: 'preparing' }>
type SettledBlock = Extract<CuaActionRowProps, { phase: 'result' }>['block']
/** A durable image reference as the gallery accepts it. */
type StoredImage = Extract<MessageImageSource, { attachment: unknown }>

const CURSOR = <IconCursorOutlineRegular size={14} />
const KEYBOARD = <IconKeyboardOutlineRegular size={14} />
const SCREENSHOT = <IconScreenshotOutlineRegular size={14} />
const WINDOW = <IconWindowOutlineRegular size={14} />

/** The generic Tool row's glyph, for a call whose method has no label. */
const GENERIC_ICON = <IconSparkleRegular size={14} />

/**
 * Glyph of each action: the cursor for acting on something already on screen,
 * the keyboard for entering content, and the window for finding, opening, or
 * reading an application.
 */
const ACTION_ICONS: Readonly<Record<CuaActionKind, React.JSX.Element>> = {
  click: CURSOR, doubleClick: CURSOR, rightClick: CURSOR, middleClick: CURSOR, mouseMove: CURSOR,
  rightDoubleClick: CURSOR, middleDoubleClick: CURSOR, rightDoubleClickAndHold: CURSOR, middleDoubleClickAndHold: CURSOR,
  clickAndHold: CURSOR, doubleClickAndHold: CURSOR, rightClickAndHold: CURSOR, middleClickAndHold: CURSOR,
  mouseDown: CURSOR, mouseUp: CURSOR, rightMouseDown: CURSOR, rightMouseUp: CURSOR, middleMouseDown: CURSOR, middleMouseUp: CURSOR,
  drag: CURSOR, rightDrag: CURSOR, middleDrag: CURSOR, scroll: CURSOR, performAction: CURSOR, selectText: CURSOR,
  placeCursorBefore: CURSOR, placeCursorAfter: CURSOR,
  typeText: KEYBOARD, paste: KEYBOARD, pressKey: KEYBOARD, keyDown: KEYBOARD, keyUp: KEYBOARD, setValue: KEYBOARD,
  screenshot: SCREENSHOT,
  getCapabilities: WINDOW, listApps: WINDOW, findApps: WINDOW, findAllApps: WINDOW, getApp: WINDOW, launchApp: WINDOW, activate: WINDOW,
  show: WINDOW, listWindows: WINDOW, getState: WINDOW, getAppState: WINDOW, getStateChanges: WINDOW, getAppStateChanges: WINDOW,
  listActions: WINDOW, getActionSchema: WINDOW,
}

/* v8 ignore next -- Non-expandable rows never invoke DisclosureRow's required toggle callback. */
const noop = (): void => undefined

function firstLine(text: string): string {
  const newline = text.indexOf('\n')
  return newline === -1 ? text : text.slice(0, newline)
}

/** Request JSON as the model wrote it, indented when it parses. */
function formatArguments(argsRaw: string): string {
  try {
    return JSON.stringify(JSON.parse(argsRaw), null, 2)
  } catch (_unparsed) {
    // A call recorded with malformed arguments stays readable as written.
    return argsRaw
  }
}

/** Result content as text: a screenshot shows its name and size, never its attachment JSON. */
function resultText(block: SettledBlock, t: CuaActionRowProps['t']): string {
  const parts = block.content.map((item) => {
    if (item.type === 'text') return item.text
    if (item.type !== 'image') return JSON.stringify(item, null, 2)
    const { attachmentId, name, width, height, bytes } = item.attachment
    return `${name ?? attachmentId} (${t('row.imageSize', { width, height, bytes })})`
  })
  if (parts.length === 0 && block.error !== undefined) parts.push(`${block.error.name}: ${block.error.code}`)
  return parts.join('\n')
}

/** Stored images of a settled result, in result order. */
function resultImages(block: SettledBlock): readonly StoredImage[] {
  return block.content.flatMap(item => item.type === 'image' ? [{ attachment: item.attachment }] : [])
}

/**
 * Whether every stored image of an open row loads. Each opening asks the loader again, so a failed
 * load is retried; the previous answer stands while a load is pending, and images count as loadable
 * before the first load settles.
 */
function useLoadableImages(images: readonly StoredImage[], loadImage: MessageImageLoader, open: boolean): boolean {
  const [loadable, setLoadable] = useState(true)
  useEffect(() => {
    if (!open) return
    let current = true
    Promise.all(images.map(image => loadImage(image.attachment))).then(
      () => { if (current) setLoadable(true) },
      () => { if (current) setLoadable(false) },
    )
    return () => { current = false }
  }, [images, loadImage, open])
  return loadable
}

/** Logged arguments and result of one call. The row renders it only while open, so a closed row formats nothing. */
function IoCard({ argsRaw, output, failed, t }: { argsRaw: string; output: string; failed: boolean; t: CuaActionRowProps['t'] }) {
  const input = useMemo(() => formatArguments(argsRaw), [argsRaw])
  return (
    <div className={css.ioCard}>
      {argsRaw !== '' && (
        <div className={css.ioSection}>
          <span className={css.ioLabel}>{t('row.input')}</span>
          <span className={css.ioText}>{input}</span>
        </div>
      )}
      {argsRaw !== '' && output !== '' && <span className={css.ioDivider} aria-hidden />}
      {output !== '' && (
        <div className={css.ioSection}>
          <span className={css.ioLabel}>{t('row.output')}</span>
          <span className={css.ioText} data-error={failed || undefined}>{output}</span>
        </div>
      )}
    </div>
  )
}

/**
 * Choose the keyboard notation of one call: names only one system accepts
 * decide it, then the enabled provider. Windows key names are the plain-word
 * form, so they also serve when neither is known.
 */
function keyPlatform({ modifiers, detail }: CuaActionModel, host: CuaKeyPlatform | null): CuaKeyPlatform {
  const names = detail.type === 'keys' ? [...detail.modifiers, detail.key] : modifiers
  return keyPlatformOf(names) ?? host ?? 'windows'
}

/** Action label, prefixed with the modifiers held during a pointer action. */
function actionTitle(model: CuaActionModel, platform: CuaKeyPlatform, t: CuaActionRowProps['t']): string {
  return model.kind === undefined ? t('row.title') : modifiedLabel(model.modifiers, t(`action.${model.kind}`), platform)
}

/** Direction and line count of one scroll axis; a positive value reveals content above or to the left. */
function scrollText(lines: number, positive: 'up' | 'left', negative: 'down' | 'right', t: CuaActionRowProps['t']): string {
  if (lines === 0) return ''
  const count = Math.abs(lines)
  return t(`scroll.${lines > 0 ? positive : negative}.${count === 1 ? 'one' : 'other'}`, { count })
}

/**
 * Observed name of the targeted window, joined with its application's, or of the application alone.
 * A target that no inspection named has no text.
 */
function targetText(names: CuaTargetNames | undefined, appHandle: string, windowId: string | undefined, t: CuaActionRowProps['t']): string {
  if (names === undefined) return ''
  const app = Object.hasOwn(names.apps, appHandle) ? names.apps[appHandle] : undefined
  const titles = Object.hasOwn(names.windows, appHandle) ? names.windows[appHandle] : undefined
  const title = windowId !== undefined && titles !== undefined && Object.hasOwn(titles, windowId) ? titles[windowId] : undefined
  if (app !== undefined && title !== undefined) return t('target.window', { app, title })
  return title ?? app ?? ''
}

function detailText(detail: CuaActionDetail, platform: CuaKeyPlatform, t: CuaActionRowProps['t'], target: string): string {
  switch (detail.type) {
    case 'none': return ''
    case 'plain': return detail.text
    case 'text': return t('detail.quoted', { text: detail.text })
    case 'keys': return keyChord(detail.modifiers, detail.key, platform)
    case 'scroll': {
      const vertical = scrollText(detail.y, 'up', 'down', t)
      const horizontal = scrollText(detail.x, 'left', 'right', t)
      if (vertical === '' || horizontal === '') return vertical + horizontal
      return t('detail.pair', { first: vertical, second: horizontal })
    }
    case 'target': return target
    /* v8 ignore next -- The action model produces only the closed detail union. */
    default: return assertNever(detail)
  }
}

/**
 * Render one `cua` call as an action label with its arguments and result on expansion.
 * The label and its glyph are the same in every state; a failed or stopped call replaces the
 * argument detail in its summary with the outcome. Keys and held modifiers use the notation of
 * the controlled computer's operating system. A successful screenshot expands to the captured
 * image instead, while the image loads and the composition registers the image gallery.
 * @param props - Keyed toolview payload and the action-row locale seat.
 * @returns The action row.
 */
export function CuaActionRow(props: CuaActionRowProps) {
  return props.phase === 'preparing' ? <PreparingActionRow {...props} /> : <StartedActionRow {...props} />
}

function PreparingActionRow({ toolName, block, useCuaHost, t }: Extract<CuaActionRowProps, { phase: 'preparing' }>) {
  const model = cuaActionModel(block.args)
  const { kind } = model
  const platform = keyPlatform(model, useCuaHost(host => host.platform))
  return (
    <div className={css.root} data-tool={toolName} data-state="preparing">
      <span className={css.visuallyHidden}>{t('row.preparing')}</span>
      <DisclosureRow
        icon={kind === undefined ? GENERIC_ICON : ACTION_ICONS[kind]}
        title={actionTitle(model, platform, t)}
        open={false}
        expandable={false}
        onToggle={noop}
        running
      />
    </div>
  )
}

function StartedActionRow({
  toolName, block, inspect, loadImage, useDisclosure, useCuaHost, useProjection, renderFactorySlot, t,
}: StartedProps) {
  const { expanded, toggle } = useDisclosure()
  const model = cuaActionModel(block.args)
  const { kind, detail } = model
  const platform = keyPlatform(model, useCuaHost(host => host.platform))
  const settled = 'kind' in block
  const argsRaw = (settled ? block.call?.argsRaw : block.argsRaw) ?? ''
  const output = settled ? resultText(block, t) : ''

  let state: 'running' | 'ok' | 'error' | 'stopped' = 'running'
  // The always-equal comparison keeps the names observed at the first render: later names never redraw a row.
  const target = useProjection(
    'cuaTargets',
    names => detail.type === 'target' ? targetText(names, detail.appHandle, detail.windowId, t) : '',
    () => true,
  )
  let summary = detailText(detail, platform, t, target)
  if (settled && block.error?.code === 'interrupted') {
    state = 'stopped'
    summary = t('row.stopped')
  } else if (settled && block.isError) {
    state = 'error'
    const reason = firstLine(output)
    summary = reason === '' ? t('row.failed') : t('row.failedWith', { reason })
  } else if (settled) {
    state = 'ok'
  }
  const incomplete = state === 'error' || state === 'stopped'

  const expandable = argsRaw !== '' || output !== ''
  const open = expanded && expandable
  // A successful screenshot opens to the captured image while its stored file loads.
  const screenshots = useMemo(
    () => settled && state === 'ok' && kind === 'screenshot' ? resultImages(block) : [],
    [block, settled, state, kind],
  )
  const loadable = useLoadableImages(screenshots, loadImage, open)
  const io = <IoCard argsRaw={argsRaw} output={output} failed={state === 'error'} t={t} />
  return (
    <div className={css.root} data-tool={toolName} data-state={state}>
      {state === 'running' && <span className={css.visuallyHidden}>{t('row.running')}</span>}
      <DisclosureRow
        icon={kind === undefined ? GENERIC_ICON : ACTION_ICONS[kind]}
        title={actionTitle(model, platform, t)}
        running={state === 'running'}
        open={open}
        expandable={expandable}
        expandOnRowClick
        keepContentWhenOpen
        onToggle={toggle}
        collapsedContent={summary !== '' && (
          <>
            <span className={css.separator} data-shimmer-decoration aria-hidden />
            <span className={css.summary} data-tone={incomplete ? state : undefined}>
              <TextShimmer>{summary}</TextShimmer>
            </span>
          </>
        )}
      >
        {open && (
          <div className={css.bodyWrap}>
            <div className={css.body}>
              {screenshots.length > 0 && loadable
                // A composition without the gallery keeps the logged call.
                ? renderFactorySlot('conversation.images.content', { images: screenshots, loadImage, align: 'start' }, { fallback: io })
                : io}
            </div>
            {inspect !== undefined && (
              <button type="button" className={css.inspectButton} onClick={inspect}>
                <IconInspectOutlineRegular />
                {t('row.inspect')}
              </button>
            )}
          </div>
        )}
      </DisclosureRow>
    </div>
  )
}
