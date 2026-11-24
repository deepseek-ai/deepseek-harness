/** Lazy source preview keeps the CodeMirror runtime and grammars out of application startup. */
import { lazy, Suspense } from 'react'
import type { ReactNode } from 'react'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { parseFileAddress } from '@deepseek-ai/dsh-util-workspace-path'
import type { DocumentPreviewProps } from '../document/contract.ts'
import { LoadingIndicator } from '../LoadingIndicator.tsx'
import type {} from './locales.ts'

const SourcePreview = lazy(async () => ({ default: (await import('./source-preview.tsx')).SourcePreview }))

/** Platform keycaps and modifier of the registered Find in file shortcut. */
export interface FindShortcut {
  readonly keys: readonly string[]
  readonly modifier: 'meta' | 'control'
}

/** Registered find shortcut; undefined while the keyboard registry is not mounted. */
export interface SourceInjected {
  hooks: { findShortcut: ObservableSnapshot<FindShortcut | undefined> }
}

/** Document owner props, this renderer's localized controls, and its find shortcut. */
export type SourceBodyProps = DocumentPreviewProps & PropsLocale<'sidebarSourcePreview'> & InjectFace<SourceInjected>

/** @param props - accumulated file contents and framework props. @returns source preview, or nothing for non-text contents. */
export function SourceBody(props: SourceBodyProps): ReactNode {
  if (props.content.kind !== 'text') return null
  const file = parseFileAddress(props.resourceAddress)
  if (file === undefined) {
    throw /* plain-error: the document type only routes file addresses here. */ new Error(
      `ui-sidebar-documentpreview: not a file address "${props.resourceAddress}"`)
  }
  return <Suspense fallback={<LoadingIndicator label={props.t('loading')} />}>
    <SourcePreview key={props.resourceAddress} {...props} content={props.content} path={file.path} />
  </Suspense>
}
