/**
 * Component Factory definitions owned by the browse picker package. The
 * in-package `DirectoryBrowser.tsx` dialog is the implementation behind two
 * definitions: `directory.browser.web`, which adapts a workspace directory-flow
 * owner onto it, and `directory.browser.dialog`, which lets any owner supply its
 * own listing source without importing this package's component. Same-package
 * tests exercise these modules directly.
 */
import { createElement } from 'react'
import type { ReactElement } from 'react'
import type { DirectoryListing } from '@deepseek-ai/dsh-api-remotes/client'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
// Type-only: the owner contract of the directory-flow holes.
import type { DirectoryFlowOwnerProps } from '@deepseek-ai/dsh-client-ui-workspace/client'
import {
  DirectoryBrowser,
  type DirectoryBrowserCreate,
  type DirectoryBrowserLabels,
  type DirectoryBrowserProps,
} from './DirectoryBrowser.tsx'
import type { NS } from './locales.ts'

/** Injected face: the browse wire calls and copy the dialog drives (bound in apply's closure). */
export interface BrowseFlowInjected {
  /** List one directory level through the Host; absent path means the Host home. */
  listDirectory: (path?: string, signal?: AbortSignal) => Promise<DirectoryListing>
  /** Create one child directory under an existing parent. */
  createDirectory: (path: string, name: string) => Promise<string>
  /** Localized dialog copy (this package's namespace). */
  t: TranslateNS<typeof NS>
}

/** The definition reads only its input props (owner conversation) and injected face. */
export type BrowseDirectoryFlowProps = DirectoryFlowOwnerProps & BrowseFlowInjected

/**
 * The visible copy of the dialog, from this package's namespace.
 * @param t - the namespace-bound translator.
 * @returns every fixed label the dialog shows.
 */
function labelsOf(t: TranslateNS<typeof NS>): DirectoryBrowserLabels {
  return {
    title: t('browser.title'),
    home: t('browser.home'),
    cancel: t('browser.cancel'),
    open: t('browser.open'),
    editPath: t('browser.editPath'),
    loading: t('browser.loading'),
    truncated: t('browser.truncated'),
    showHidden: t('browser.showHidden'),
  }
}

/**
 * The optional folder-creation face: the owner's call and this namespace's copy.
 * @param directory - the owner's create call.
 * @param t - the namespace-bound translator.
 * @returns the create face the dialog renders when its owner offers creation.
 */
function createOf(directory: DirectoryBrowserCreate['directory'], t: TranslateNS<typeof NS>): DirectoryBrowserCreate {
  return {
    directory,
    labels: {
      newFolder: t('browser.newFolder'),
      folderName: t('browser.folderName'),
      untitledFolder: t('browser.untitledFolder'),
      createIn: name => t('browser.createIn', { name }),
      create: t('browser.create'),
    },
  }
}

/**
 * Adapts a workspace directory-flow owner onto the dialog — a confirmed
 * directory is the picked path, dismissal is the cancellation. Browse failures
 * (unreadable targets, create conflicts) stay inside the dialog's own alert
 * surfaces, so the owner's `onError` arm is never driven here.
 * @param props - Factory input props (the owner conversation) plus the injected browse face.
 * @returns the dialog element (renders nothing while closed).
 */
export function BrowseDirectoryFlow(props: BrowseDirectoryFlowProps): ReactElement {
  return createElement(DirectoryBrowser, {
    open: props.open,
    busy: props.busy,
    listDirectory: props.listDirectory,
    create: createOf(props.createDirectory, props.t),
    onOpen: props.onPicked,
    onClose: props.onCancel,
    labels: labelsOf(props.t),
  })
}

/**
 * Input props of the reusable `directory.browser.dialog` Factory: an owner with
 * its own directory source supplies the listing call, dialog state, and pick
 * callbacks. Copy is injected by the Factory, except a `title` that names the
 * owner's source; creation is offered only when `createDirectory` is present.
 */
export interface DirectoryBrowserDialogProps {
  /** Dialog visibility. */
  readonly open: boolean
  /**
   * Localized heading and accessible name of the dialog, for an owner whose
   * directory source the dialog's own title does not describe, such as another
   * machine. Omission uses the dialog's own title.
   */
  readonly title?: string
  /** The owner's confirm is in flight: Open disables, the view freezes. */
  readonly busy: boolean
  /** List one level of the owner's directory source; absent path means that source's home. */
  readonly listDirectory: DirectoryBrowserProps['listDirectory']
  /** Optional child-directory creation in the owner's source. */
  readonly createDirectory?: DirectoryBrowserCreate['directory']
  /** The operator confirmed a directory. */
  readonly onOpen: DirectoryBrowserProps['onOpen']
  /** Close without picking. */
  readonly onClose: DirectoryBrowserProps['onClose']
}

/** Definition props: the owner's input plus the labels this package injects. */
export type DirectoryBrowserDialogDefinitionProps = DirectoryBrowserDialogProps & { readonly t: TranslateNS<typeof NS> }

/**
 * Definition of the reusable `directory.browser.dialog` Component Factory. It
 * renders the package-local DirectoryBrowser over any owner-provided listing
 * source; owners reach it through the slot renderer, never by importing the
 * component.
 * @param props - owner input props plus the injected namespace translator.
 * @returns the dialog element (renders nothing while closed).
 */
export function DirectoryBrowserDialog(props: DirectoryBrowserDialogDefinitionProps): ReactElement {
  const { createDirectory, title, t, ...input } = props
  const labels = labelsOf(t)
  return createElement(DirectoryBrowser, {
    ...input,
    labels: title === undefined ? labels : { ...labels, title },
    ...(createDirectory === undefined ? {} : { create: createOf(createDirectory, t) }),
  })
}
