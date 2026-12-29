/** Code and ordinary text share the code viewer, which also edits them. */
import { useCallback, useState } from 'react'
import type { ReactNode } from 'react'
import type { CodeViewerRetention } from '@deepseek-ai/dsh-client-ui-code-viewer/client'
import type { PropsRenderFactories } from '@deepseek-ai/dsh-client-ui-slots/client'
import { parseFileAddress } from '@deepseek-ai/dsh-util-workspace-path'
import type { DocumentPreviewProps } from '../document/contract.ts'
import type { CodeBodyLocale } from './locales.ts'
import css from '../TextPreview.module.css'

/** Document owner props and Factory renderer used to delegate code presentation. */
export type CodeBodyProps = DocumentPreviewProps & PropsRenderFactories & CodeBodyLocale

/** A load failure belongs to the mounted file address. */
function CodeFile(props: CodeBodyProps & {
  content: Extract<CodeBodyProps['content'], { kind: 'text' }>
  path: string
  retain: CodeViewerRetention
}): ReactNode {
  const { content, wrap, scrollportRef, path, edit, retain, renderFactorySlot } = props
  const [failed, setFailed] = useState(false)
  const onLoadFailure = useCallback(() => { setFailed(true) }, [])
  const fallback = <p role="alert" className={css.statusLine}>{props.t('failed')}</p>
  if (failed) return fallback
  return renderFactorySlot('code.viewer', {
    code: content.text,
    path,
    wrap,
    partial: !content.eof,
    edit,
    scrollportRef,
    onLoadFailure,
    retain,
  }, { fallback })
}

/**
 * Render accumulated text pages through the `code.viewer` Factory, reporting an unavailable or failed viewer in place.
 * @param props - accumulated file contents and framework props.
 * @returns code viewer occurrence, failure notice, or nothing for non-text contents.
 */
export function CodeBody(props: CodeBodyProps): ReactNode {
  const { tab } = props.useTabInfo()
  if (props.content.kind !== 'text') return null
  const file = parseFileAddress(props.resourceAddress)
  if (file === undefined) {
    throw /* plain-error: the document type only routes file addresses here. */ new Error(
      `ui-sidebar-documentpreview: not a file address "${props.resourceAddress}"`)
  }
  // Tab ids are unique within one Session only.
  const retain = { key: JSON.stringify([props.sessionId, tab.id]), address: props.resourceAddress, signal: tab.signal }
  return <CodeFile key={props.resourceAddress} {...props} content={props.content} path={file.path} retain={retain} />
}
