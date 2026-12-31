/**
 * Shared harness for the body specs: a real store instance, a real face over a
 * scripted paged read, a scripted `useResource`, and the owner props a tab
 * record carries.
 *
 * The framework's standard kit is replaced by the few members these components
 * read, behind one documented cast, so the specs exercise the components and
 * not the slot runtime.
 */
import { sessionSnapshot, contextMenuHook } from '@deepseek-ai/dsh-client-test-runtime'
import { onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { ResourceRegistry } from '../../resources/src/client/resources.ts'
import type { PropsRenderFactories, PropsRenderSlots } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { Mock } from 'vitest'
import { act } from '@testing-library/react'
import { createElement, useSyncExternalStore } from 'react'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { RemoteFailure, RemoteResult } from '@deepseek-ai/dsh-api-remotes/client'
import type { ResourceSnapshot, Resources } from '@deepseek-ai/dsh-client-resources/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { WorkspaceFileStat, WorkspaceFileText } from '@deepseek-ai/dsh-api-workspace-files/types'
import type { SessionSnapshot } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SnapshotSelectorHook } from '@deepseek-ai/dsh-client-store/client'
import type { TextPreviewProps } from '../src/client/TextPreview.tsx'
import { textFace } from '../src/client/face.ts'
import type { DocumentEditing, TextInjected } from '../src/client/face.ts'
import type {
  DocumentFileBytes, ReadDocumentBytes, ReadWorkspaceFilePage, SessionFile, StatDocument, WriteDocumentBytes,
} from '../src/client/rpc.ts'
import { createTextStore } from '../src/client/store.ts'
import type { TextStore } from '../src/client/store.ts'
import { UnsavedTabs } from '../src/client/unsaved.ts'
import type { DocumentPreviewProps } from '../src/client/document/contract.ts'
import type { CodeViewerInput } from '@deepseek-ai/dsh-client-ui-code-viewer/client'
import { LazyCodeViewer } from '@deepseek-ai/dsh-client-ui-code-viewer/src/client/LazyCodeViewer.tsx'
import { CODE_BODY_ID } from '../src/client/code/index.ts'
import type { TabId } from '@deepseek-ai/dsh-client-ui-dockkit/client'

type BodySlot = PropsRenderSlots<'sidebar.right.tab.document'>['renderSlot']

export function createResources(): ResourceRegistry {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  return new ResourceRegistry(ctx)
}

const noopRegisterEditor = () => () => {}
const emptyShortcut: <T>(select: (value: undefined) => T) => T = select => select(undefined)
const lightColorScheme: <T>(select: (value: 'light') => T) => T = select => select('light')
const echoTranslate = (key: string): string => key

/** Factory renderer mounting the real `LazyCodeViewer` for `code.viewer` occurrences without keyboard or theme services. */
export const codeViewerFactory: PropsRenderFactories['renderFactorySlot'] = (name, input) => {
  if (name !== 'code.viewer') return createElement('div', { 'data-navigator-factory': name })
  return createElement(LazyCodeViewer, {
    ...(input as CodeViewerInput),
    registerEditor: noopRegisterEditor,
    useFindShortcut: emptyShortcut,
    useSaveShortcut: emptyShortcut,
    useColorScheme: lightColorScheme,
    t: echoTranslate,
  })
}

/** Preserve the body-slot callback used by component fixtures. */
export function documentSlots(body: BodySlot): TextPreviewProps['renderSlot'] {
  return (name: string, owner: unknown, options?: unknown) => name === 'sidebar.right.tab.document'
    ? body(name, owner as Parameters<BodySlot>[1], options as Parameters<BodySlot>[2])
    : null
}

export const TAB_ID = 'tab-1' as TabId
export const SESSION = 's-1' as SessionId
/** The directory the session works in, as `useProjection` reports it. */
export const ROOT = '/host/project'
/** The path relative to the session's workspace root, as the Host receives it. */
export const PATH = 'work/notes.md'
export const ABSOLUTE_PATH = `${ROOT}/work/notes.md`
/** The tab's address: the file under this session's scope. */
export const ADDRESS = 'dsh-resource://file/session/s-1/work/notes.md'
/** What the address names, as the face receives it. */
export const FILE: SessionFile = { sessionId: SESSION, path: PATH }

/** One page the Host would return: the lines joined without a terminator, and their count. */
export function page(offset: number, lines: readonly string[], eof: boolean, version = 'v1'): RemoteResult<WorkspaceFileText> {
  return { ok: true, value: { absolutePath: ABSOLUTE_PATH, version, offset, text: lines.join('\n'), lines: lines.length, eof, bytes: 100 } }
}

/** One complete file the Host would return. */
export function complete(body: string | Uint8Array, version = 'v1'): RemoteResult<DocumentFileBytes> {
  const bytes = Uint8Array.from(typeof body === 'string' ? new TextEncoder().encode(body) : body)
  // Settling at once keeps the order of a staged race apart from how long this environment takes to read a Blob.
  const data = Object.assign(new Blob([bytes]), { arrayBuffer: () => Promise.resolve(bytes.slice().buffer) })
  return { ok: true, value: { absolutePath: ABSOLUTE_PATH, version, offset: 0, eof: true, bytes: bytes.byteLength, data } }
}

/** One answered write or version check. */
export function stat(version: string): RemoteResult<WorkspaceFileStat> {
  return { ok: true, value: { absolutePath: ABSOLUTE_PATH, version, bytes: 1 } }
}

/** Host access for edit mode, scripted by the spec. */
export function editAccess(instance?: ReturnType<TextStore['create']>) {
  const marks = new Set<object>()
  return {
    write: vi.fn<WriteDocumentBytes>(), stat: vi.fn<StatDocument>(), unsaved: new UnsavedTabs(),
    tabState: (_sessionId: SessionId, id: TabId) => instance?.getSnapshot().byTab[id],
    markDirty: () => {
      const mark = {}
      marks.add(mark)
      return () => { marks.delete(mark) }
    },
    notifyFailure: vi.fn<NonNullable<DocumentEditing['notifyFailure']>>(),
    /** How many marks of unsaved changes the tab holds now. */
    marks: () => marks.size,
  }
}

/** One failed page read. */
export function failure(code: string, details: Record<string, unknown> = {}): RemoteResult<WorkspaceFileText> {
  return { ok: false, error: { code, message: 'boom', details } as unknown as RemoteFailure }
}

/** The `file` resource's metadata: live, or failed beside the last live value. */
function meta(
  version: string | undefined, failure: RemoteFailure | undefined,
): ResourceSnapshot<WorkspaceFileStat> {
  const value = version === undefined ? undefined : { absolutePath: ABSOLUTE_PATH, version, bytes: 100 }
  return failure === undefined
    ? { status: version === undefined ? 'loading' : 'live', value, failure: undefined }
    : { status: 'failed', value, failure }
}

/** Test-local selector hook over a framework-neutral store instance. */
function hookOf<T>(inst: { subscribe: (fn: () => void) => () => void; getSnapshot: () => T }) {
  return function useSelector<S>(sel: (s: T) => S): S {
    return sel(useSyncExternalStore(inst.subscribe, inst.getSnapshot))
  }
}

/** Key-echoing translate that also shows its parameters. */
export function t(key: string, params?: Record<string, unknown>): string {
  return params === undefined ? key : `${key}(${Object.entries(params).map(([k, v]) => `${k}=${String(v)}`).join(',')})`
}

/** Flush page reads that resolved since the last render, then React's work. */
export async function settle(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

/** What one tab record's harness hands a spec. Named so the helper's declaration stays portable. */
export interface Harness {
  /** The live store instance both components read. */
  instance: ReturnType<TextStore['create']>
  /** The face bound to the scripted read. */
  face: TextInjected
  /** The actions the tab offers, which a spec spies on. */
  tabActions: {
    bindCommands: Mock<(...args: never[]) => () => void>
    openResource: Mock<(...args: never[]) => void>
    openTab: Mock<(...args: never[]) => void>
    close: Mock<(...args: never[]) => void>
    replace: Mock<(...args: never[]) => void>
  }
  /** The scripted paged read. */
  read: Mock<ReadWorkspaceFilePage>
  /** The complete byte reader. */
  bytes: Mock<ReadDocumentBytes>
  /** The scripted writes, version checks, and unsaved-tab records. */
  access: ReturnType<typeof editAccess>
  /** The tab record's lifetime. */
  controller: AbortController
  /** Current file metadata. */
  readonly file: WorkspaceFileStat | undefined
  /** The scripted `useResource`. */
  useResource: Mock<() => ResourceSnapshot<WorkspaceFileStat>>
  /** Composed props for one navigation state. */
  props: (navigation?: { params?: unknown; revision: number }) => TextPreviewProps
  /** Script what one offset resolves to from now on. */
  script(offset: number, result: RemoteResult<WorkspaceFileText>): void
  /** Publish another metadata version to every subscriber without acknowledging any tab's content. */
  setVersion(version: string | undefined): void
  /** Publish the metadata as failed with `failure`, or live again with `undefined`. */
  setFailure(failure: RemoteFailure | undefined): void
  /** Report whether the `files` page type is registered, which the handoff asks before it opens one. */
  setFileBrowser(registered: boolean): void
  /** Move the session's directory, which roots the file browser's tree; `undefined` for an unknown one. */
  setDirectory(directory: string | undefined): void
  /** Addresses that already have a tab in the session. */
  openAddresses: Set<string>
}

/**
 * One tab record's harness.
 * @param script - the page each offset resolves to; an unscripted offset fails `not-found`.
 * @param tabId - owning tab record.
 * @param address - the tab's content address, when a spec needs one other than {@link ADDRESS}.
 * @returns the store, the scripted faces, and a props builder.
 */
export function harness(
  script: Record<number, RemoteResult<WorkspaceFileText>> = {},
  tabId = TAB_ID,
  address = ADDRESS,
  host?: { id: string; cwd: string },
): Harness {
  const instance = createTextStore().create()
  const pages: Record<number, RemoteResult<WorkspaceFileText>> = { ...script }
  const read = vi.fn<ReadWorkspaceFilePage>((_session, _path, offset) =>
    Promise.resolve(pages[offset] ?? failure('workspace-file/not-found', { path: PATH })))
  const bytes = vi.fn<ReadDocumentBytes>()
  const access = editAccess(instance)
  const current = { version: 'v1' as string | undefined, failure: undefined as RemoteFailure | undefined }
  // The face subscribes to the same source that the component's `useResource` reads.
  const metadata = createSnapshotStore(meta(current.version, current.failure))
  const resources: Resources = { source: () => metadata, register: () => () => {}, pin: () => {} }
  const face = textFace(read, bytes, resources, access)(SESSION, instance.actions)
  const refresh = (): void => { act(() => { metadata.set(meta(current.version, current.failure)) }) }
  const useResource = vi.fn<() => ResourceSnapshot<WorkspaceFileStat>>(() => metadata.getSnapshot())
  const controller = new AbortController()
  onTestFinished(() => { controller.abort() })
  const tabActions = { bindCommands: vi.fn(() => vi.fn()), openResource: vi.fn(), openTab: vi.fn(), close: vi.fn(), replace: vi.fn() }
  const browser = { registered: true, directory: ROOT as string | undefined }
  const openAddresses = new Set([address])
  const useSession: SnapshotSelectorHook<SessionSnapshot> = select => select(sessionSnapshot(SESSION))
  const definitions = [rowDefinition]
  const renderSlot: TextPreviewProps['renderSlot'] = (key: string, owner: unknown) => {
    if (key === 'sidebar.right.tab.document') {
      return createElement(FixtureRows, { content: (owner as DocumentPreviewProps).content })
    }
    if (key === 'sidebar.right.tab.document.action') return null
    return createElement('div', {
      'data-slot': key,
      'data-slot-path': (owner as { absolutePath: string }).absolutePath,
    })
  }
  const props = (navigation: { params?: unknown; revision: number } = { revision: 1 }) => ({
    useTabInfo: () => ({
      sidebar: { expanded: true, fullscreen: false },
      panel: { id: 'pane-1', isFloating: false },
      tab: {
        id: tabId, kind: 'text', contentId: address, title: 'notes.md', visible: true,
        navigation: { address, params: navigation.params, revision: navigation.revision },
        signal: controller.signal,
        actions: tabActions,
      },
    }),
    sessionId: SESSION,
    useResource,
    useContextMenu: contextMenuHook(),
    useStore: hookOf(instance),
    actions: instance.actions,
    ...face,
    isOpen: (target: string) => openAddresses.has(target),
    useDirectoryPreviews: (select: (registered: boolean) => unknown) => select(browser.registered),
    useSession,
    useProjection: (key: string) => key === 'workingDirectory' ? browser.directory : host,
    useDocumentPreviews: () => definitions,
    renderSlot,
    renderFactorySlot: (key: string) => createElement('div', { 'data-navigator-factory': key }),
    t,
  }) as TextPreviewProps
  return {
    instance,
    face,
    tabActions,
    read,
    bytes,
    access,
    controller,
    get file() { return metadata.getSnapshot().value },
    useResource,
    props,
    script(offset, result) { pages[offset] = result },
    setVersion(version) { current.version = version; refresh() },
    setFailure(failure) { current.failure = failure; refresh() },
    setFileBrowser(registered) { browser.registered = registered },
    setDirectory(directory) { browser.directory = directory },
    openAddresses,
  }
}

/** Native byte result returned by the generated workspace Remote. */
export function byteResult(data = new Uint8Array([0, 1, 255])): RemoteResult<DocumentFileBytes> {
  return { ok: true, value: { absolutePath: '/host/notes', version: 'v1', offset: 0, eof: true, bytes: data.byteLength, data: new Blob([data]) } }
}

/**
 * Settings forms whose Host serves no namespace, so settings-gated contributions stay off.
 * @returns the `configForms` service value for a plugin under test.
 */
export function unservedConfigForms(): never {
  const loading = createSnapshotStore({ status: 'loading', value: undefined, base: undefined, user: undefined, revision: undefined, writable: false })
  return {
    developerTools: { enabled: createSnapshotStore(true) },
    get: () => ({
      getSnapshot: () => loading.getSnapshot(), subscribe: (listener: () => void) => loading.subscribe(listener), set: async () => false,
    }),
    whileServed: () => () => {},
  } as never
}

/** A DOM-based renderer exercises the document owner's source-row navigation without mounting CodeMirror. */
export function FixtureRows({ content }: Pick<DocumentPreviewProps, 'content'>) {
  if (content.kind !== 'text') return null
  return content.pages.flatMap((page) => {
    if (page.lines === 0) return []
    return page.text.split('\n').map((line, index) => createElement('div', {
      key: page.offset + index, 'data-textpreview-line': page.offset + index,
    }, line + '\n'))
  })
}

export const rowDefinition = {
  id: CODE_BODY_ID, extensions: [], priority: 'builtin', title: () => 'Code', loading: 'text-pages', wrap: true, sourceLines: true,
} as const
