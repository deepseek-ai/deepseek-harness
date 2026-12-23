/**
 * Code body: delegates read-only code rendering to the `code.viewer` Component Factory, falling back to the plain-text
 * body when the factory is absent or reports a load or mount failure.
 */
import { useCallback, useLayoutEffect, useState } from 'react'
import type { ReactNode } from 'react'
import type {} from '@deepseek-ai/dsh-client-ui-code-viewer/client'
import type { PropsRenderFactories } from '@deepseek-ai/dsh-client-ui-slots/client'
import { parseFileAddress } from '@deepseek-ai/dsh-util-workspace-path'
import type { DocumentPreviewProps } from '../document/contract.ts'
import { TextBody } from '../text/TextBody.tsx'

/** Document owner props and Factory renderer used to delegate code presentation. */
export type CodeBodyProps = DocumentPreviewProps & PropsRenderFactories

/** One file's code viewer occurrence; switches to plain text for this address if the editor fails to load or mount. */
function CodeFile(props: CodeBodyProps & {
  content: Extract<CodeBodyProps['content'], { kind: 'text' }>
  path: string
}): ReactNode {
  const { content, wrap, scrollportRef, path, renderFactorySlot } = props
  const [failed, setFailed] = useState(false)
  const onLoadFailure = useCallback(() => { setFailed(true) }, [])
  // Re-notify the tab scrollport after plain-text rows mount so a pending initial line navigation lands on them.
  useLayoutEffect(() => {
    if (failed) scrollportRef(null)
  }, [failed, scrollportRef])
  if (failed) return <TextBody {...props} />
  return renderFactorySlot('code.viewer', {
    code: content.text,
    path,
    wrap,
    partial: !content.eof,
    scrollportRef,
    onLoadFailure,
  }, {
    fallback: <TextBody {...props} />,
  })
}

/**
 * Render accumulated text pages through the `code.viewer` Factory, falling back to plain text on absence or failure.
 * @param props - accumulated file contents and framework props.
 * @returns code viewer occurrence, plain-text fallback, or nothing for non-text contents.
 */
export function CodeBody(props: CodeBodyProps): ReactNode {
  if (props.content.kind !== 'text') return null
  const file = parseFileAddress(props.resourceAddress)
  if (file === undefined) {
    throw /* plain-error: the document type only routes file addresses here. */ new Error(
      `ui-sidebar-documentpreview: not a file address "${props.resourceAddress}"`)
  }
  return <CodeFile key={props.resourceAddress} {...props} content={props.content} path={file.path} />
}
