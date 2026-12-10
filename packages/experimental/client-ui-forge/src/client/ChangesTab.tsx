/**
 * Body of the changes tab: the local changes of the Session's checkout in a
 * chosen scope, or the changes of one of its change requests, as one list of
 * file sections under a toolbar that jumps between files and switches the
 * layout. The view reads the changes when it opens, on each navigation, on
 * refresh, and when the change request's head or the checkout's `branch`
 * scope summary changes; a read keeps the previous changes on screen until it settles.
 * File sections receive values that keep their identity across renders, so a
 * render of the view redraws only the sections whose own values changed, and
 * an expanded file draws its lines once its section comes near the scrollport.
 */

import {
  useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type KeyboardEvent,
  type ReactNode, type RefObject,
} from 'react'
import clsx from 'clsx'
import {
  Button, IconBranchOutlineRegular, IconChevronDownOutlineRegular, IconChevronsUpDownOutlineRegular, IconCompareSplitOutlineRegular,
  IconInfoOutlineRegular, IconNowrapFillRegular, IconWorkspaceTreeOutlineRegular,
  IconWrapFillRegular,
  Menu, Modal, Tooltip,
  type MenuEntry,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {
  GlobalStandardProps, HostObservable, InjectFace, PropsLocale, PropsRenderSlots, PropsRuntime, PropsStore,
} from '@deepseek-ai/dsh-client-ui-slots/client'
// Type-only: the `useMediaQuery` standard prop merge.
import type {} from '@deepseek-ai/dsh-client-ui-responsive/client'
import type { SidebarRightTabInfo } from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import { fileAddressFor, pathPartsOf } from '@deepseek-ai/dsh-util-workspace-path'
import type {
  ForgeBaseBranch, ForgeBaseBranches, ForgeChangeCommits, ForgeChangeRequestDiff, ForgeCommitRange, ForgeDiffFile, ForgeExtensionState,
  ForgeLensFrame, ForgeLensKeep, ForgeLensRequest, ForgeLocalCommits, ForgeLocalDiff, ForgeLocalScope, ForgeLocalWrite,
  ForgeLocalWriteResult,
} from '../types.ts'
import { restorable } from '../restore.ts'
import { lensVersion } from '../lens-version.ts'
import type {
  ForgeCommitList, ForgeReviewData, ForgeReviewRequest, ForgeReviewResult, ForgeReviewThread, ForgeReviewWrite, ForgeReviewWriteResult,
  ForgeThreadId, ForgeViewedFiles, ForgeViewedRequest,
} from '@deepseek-ai/dsh-experimental-forge/types'
import { sameReviewSource, type RemovedRecord, type ReviewQueue } from './review-queue.ts'
import { ReviewThread, useFileReview } from './ReviewThread.tsx'
import type { ReviewActions } from './ReviewComposer.tsx'
import { SubmitReview } from './SubmitReview.tsx'
import type { QuoteCopy, ReviewHead, ReviewSelection, ReviewSource } from './review.ts'
import { BaseMenu } from './BaseMenu.tsx'
import { HeadMenu } from './HeadMenu.tsx'
import { parseChangesAddress, type ChangesSource, type ChangesTarget } from './changes-address.ts'
import type { ChangesHead, ChangesLens, createChangesStore } from './changes-store.ts'
import { ChangeStatus, type BoundStatusActions, type ChangeStatusFacts } from './ChangeStatus.tsx'
import { CommitMenu } from './CommitMenu.tsx'
import { HideTestsSwitch, LensControl, LensMenu, LENSES, ViewedProgress } from './ReviewControls.tsx'
import { viewedStateOf, type ViewedFiles, type ViewedMarks } from './viewed-files.ts'
import { hostViewedOf, useHostViewed, type HostViewed } from './host-viewed.ts'
import { Counts, countsColumn, DiffFile, type DiffFileAction, type DiffFileHandlers } from './DiffFile.tsx'
import { SectionReach } from './section-reach.ts'
import { FileTreePane, type FileTreePosition } from './FileTreePane.tsx'
import { changedFileTree, filesInTreeOrder } from './file-tree.ts'
import { ChangedFilesMenu, type ChangedFilesProps, type ChangedFilesState } from './ChangedFiles.tsx'
import { ChangesLoading } from './ChangesLoading.tsx'
import { drawnLines, matchesHunks, revealGap, textLines, type GapExpansion, type GapReveal } from './diff-rows.ts'
import { ChangeRequestGlyph, ForgeGlyph } from './glyphs.tsx'
import { useLocalWrites } from './local-writes.ts'
import type { ForgePanelKey, NS } from './locales.ts'
import { useForgeCopy } from './forge-copy.ts'
import { RefreshGlyph } from './RefreshGlyph.tsx'
import { ViewOptionsMenu } from './ViewOptionsMenu.tsx'
import type { ForgeLensDescription } from './changes-service.ts'
import type { SourcedAnnotation, ViewAnnotations } from './annotations.ts'
import { foldedHunks, useLensRun } from './lens-filter.ts'
import { LensFilterMenu, type LensChoice } from './LensFilter.tsx'
import type {} from './slots.ts'
import { observeHeaderFold, observeToolbarFold } from './toolbar-fold.ts'
import type { FileThreads, ThreadActions, ThreadFocus, ThreadWrite } from './ReviewThreads.tsx'
import { inFileOrder, type ThreadFilter } from './review-threads.ts'
import { usePlacedThreads, useThreadRead, type PlacedThread } from './thread-state.ts'
import { ThreadList } from './ThreadList.tsx'
import type { HostStream, NoticeOptions, PanelSnapshot, StreamSnapshot } from './source.ts'
import { numberOf, openChangeRequestOf, TONE_LABEL, toneOf, type ChangeRequestEntry, type ChangesPanelState } from './status.ts'
import css from './ChangesTab.module.css'

type Translate = PropsLocale<typeof NS>['t']

/** Kind of a local scope. */
type ScopeKind = ForgeLocalScope['kind']

/**
 * A file the view scrolls to once, and the thread card it centers there with whether that card takes the focus. The
 * thread's web page opens instead when the changes read by then lack the file; null without a page.
 */
interface Wanted {
  readonly path: string
  readonly center: { readonly id: ForgeThreadId; readonly focus: boolean; readonly url: string | null } | null
}

/** Business face of the changes tab body. */
export interface ChangesTabInjected {
  /** Append a frozen comment to the main input without submitting it. */
  readonly addReviewToInput: (selection: ReviewSelection) => boolean | Promise<boolean>
  /** Records retained across Session switches and cleared when this tab occurrence closes. */
  readonly reviewQueue: (tab: Pick<ChangesViewTab, 'id' | 'signal'>) => ReviewQueue
  /** Publish one comment or a completed review; never retries mutations. */
  readonly submitReview: (url: string, request: ForgeReviewRequest) => Promise<RemoteResult<ForgeReviewResult>>
  /**
   * Panel source while visible, which the renderer releases for an inactive key; and the plugin annotations of a view by
   * its address, which the renderer binds as `useAnnotations`.
   */
  readonly keyedHooks: {
    readonly panel: (visibility: string) => HostObservable<PanelSnapshot> | undefined
    readonly annotations: (address: string) => HostObservable<ViewAnnotations>
  }
  /**
   * Lens titles Client plugins describe, the Host's lenses and annotation limit, and the active UI language; bound as
   * `useLenses`, `useExtensions`, and `useLocale`.
   */
  readonly hooks: {
    readonly lenses: HostObservable<readonly ForgeLensDescription[]>
    readonly extensions: HostObservable<StreamSnapshot<ForgeExtensionState | null>>
    readonly locale: HostObservable<string>
  }
  /** The actions the status blocks of a change request's view run on it, beyond opening a link. */
  readonly changeActions: BoundStatusActions
  /** Classify the shown files with a Host lens; `signal` aborts the stream. */
  readonly changesLens: (request: ForgeLensRequest, signal: AbortSignal) => HostStream<ForgeLensFrame>
  /** Open the panel stream again after it ended. */
  readonly reconnect: () => void
  /** Read the local changes of one scope; `signal` aborts the read. */
  readonly localDiff: (scope: ForgeLocalScope, signal: AbortSignal) => Promise<RemoteResult<ForgeLocalDiff>>
  /** Stage, unstage, or restore files of the local changes, or return index entries to an earlier tree; never retried. */
  readonly localWrite: (write: ForgeLocalWrite) => Promise<RemoteResult<ForgeLocalWriteResult>>
  /**
   * Read the branches the `branch` scope of the head branch `head`, by its full ref, or of the Session's own checkout
   * for null, can compare with, whose names contain `query`; `signal` aborts the read.
   */
  readonly diffBases: (head: string | null, query: string, signal: AbortSignal) => Promise<RemoteResult<ForgeBaseBranches>>
  /** Read the new side of one file in a local scope. */
  readonly localText: (scope: ForgeLocalScope, path: string) => Promise<RemoteResult<string>>
  /**
   * List the commits of the `branch` scope of the head branch `head`, or of the Session's own checkout for null,
   * compared with `base`, or with the automatic fork point for null; `signal` aborts the read.
   */
  readonly localCommits: (head: string | null, base: string | null, signal: AbortSignal) => Promise<RemoteResult<ForgeLocalCommits>>
  /** Read the changes of a change request, or of consecutive commits of it, by its binding URL; `signal` aborts the read. */
  readonly changeRequestDiff: (
    url: string, commits: ForgeChangeCommits | null, signal: AbortSignal,
  ) => Promise<RemoteResult<ForgeChangeRequestDiff>>
  /** List the commits of a change request, or null when its provider does not read commits; `signal` aborts the read. */
  readonly changeRequestCommits: (url: string, signal: AbortSignal) => Promise<RemoteResult<ForgeCommitList | null>>
  /** The Session's viewed marks, kept in the browser for local changes, chosen commits, and hosts that keep none. */
  readonly viewedFiles: ViewedFiles
  /**
   * Read the signed-in user's viewed marks on a change request's files at `headSha`, or null when its provider keeps
   * none; `fresh` skips the marks the host keeps, and `signal` aborts the read.
   */
  readonly changeRequestViewed: (
    url: string, headSha: string, fresh: boolean, signal: AbortSignal,
  ) => Promise<RemoteResult<ForgeViewedFiles | null>>
  /** Set or clear the signed-in user's viewed mark on one file of a change request. */
  readonly setFileViewed: (url: string, request: ForgeViewedRequest) => Promise<RemoteResult<void>>
  /** Read one file of a change request at a commit. */
  readonly changeRequestText: (url: string, commit: string, path: string) => Promise<RemoteResult<string>>
  /** Read the review threads of a change request at the head of its latest status; `signal` aborts the read. */
  readonly changeRequestReview: (
    url: string, headSha: string, fresh: boolean, signal: AbortSignal,
  ) => Promise<RemoteResult<ForgeReviewData>>
  /** Write to the review threads or the pending review of a change request; never retries a write. */
  readonly changeRequestReviewWrite: (url: string, write: ForgeReviewWrite) => Promise<RemoteResult<ForgeReviewWriteResult>>
  /** Quote a whole review thread of the change request at `url` in the main input without submitting it. */
  readonly addThreadToInput: (thread: ForgeReviewThread, url: string, range: string | null) => boolean | Promise<boolean>
  /** Open a URL outside the app. */
  readonly openLink: (url: string) => void
  /** Copy a path to the clipboard and report the outcome. */
  readonly copyPath: (path: string) => void
  /** Ask the Session's Agent to create a change request for its changes, reporting the outcome. */
  readonly createChangeRequest: () => void
  /** Show a notice: a failure unless the options name another tone, with the undo action they carry. */
  readonly report: (key: ForgePanelKey, options?: NoticeOptions) => void
}

/** Full props of the changes tab body. */
export type ChangesTabProps =
  Pick<PropsRuntime<'sidebar.right.pane.tab'>, 'useTabInfo' | 'sessionId'>
  & Pick<PropsRenderSlots<'forge.changes.toolbar' | 'forge.changes.file.menu' | 'forge.diff.line.annotation' | 'forge.diff.comment.actions'>,
    'renderSlot'>
  & PropsStore<ReturnType<typeof createChangesStore>>
  & InjectFace<ChangesTabInjected>
  & PropsLocale<typeof NS>
  & Pick<GlobalStandardProps, 'useMediaQuery'>

/** The tab facts the changes view reads: its sidebar tab's, or the review page's for one change request. */
export interface ChangesViewTab extends Pick<SidebarRightTabInfo['tab'], 'visible' | 'navigation' | 'signal'> {
  /** Identity the view's choices and pending review comments are kept under. */
  readonly id: string
  /** Bind the view's refresh to the tab's refresh command; returns the unbinding. */
  readonly actions: Pick<SidebarRightTabInfo['tab']['actions'], 'bindCommands'>
}

/** The tab's props that it resolves itself before it draws the view. */
type TabOnlyProps = 'useTabInfo' | 'sessionId' | 'usePanel' | 'useAnnotations' | 'useLocale' | 'useMediaQuery' | 'changeActions'

/** Props of the changes view, which the changes tab and the review page draw. */
export type ChangesViewProps = Omit<ChangesTabProps, TabOnlyProps> & {
  /** Tab facts. */
  readonly tab: ChangesViewTab
  /** What the view shows. */
  readonly source: ChangesSource
  /** The view plugins see, or null on the review page, where plugin slots and annotations do not show. */
  readonly target: ChangesTarget | null
  /**
   * Whether the toolbar offers refresh. A surface whose own refresh reads the view again, through the tab's refresh
   * command, leaves it out.
   */
  readonly toolbarRefresh?: boolean | undefined
  /** The panel facts while known, and whether their stream ended. */
  readonly snapshot: { readonly state: ChangesPanelState | null; readonly disconnected: boolean } | undefined
  /** Plugin annotations of the view, or undefined before any. */
  readonly annotations: ViewAnnotations | undefined
  /** Open a file of the checkout in the right sidebar, by its absolute path; undefined where no sidebar shows. */
  readonly openFile: ((path: string) => void) | undefined
  /** Copy of the quote actions where they quote somewhere other than the Session's input. */
  readonly quoteCopy?: QuoteCopy | undefined
  /** Browser queue identity where it differs from the view's state identity, as for a review resource tab. */
  readonly reviewQueueId?: string | undefined
  /**
   * What the status control of a change request's view needs; undefined where the surroundings show the status, as on
   * the review page, and the view then has no such control.
   */
  readonly status?: ChangeStatusFacts | undefined
}

/** Changes of either source as the view draws them. */
type ChangesData =
  | {
    readonly kind: 'local'
    readonly files: readonly ForgeDiffFile[]
    /** Scope the files were read in. */
    readonly scope: ForgeLocalScope
    /** The branch the files show in place of the Session's checked-out one, or null for the Session's own checkout. */
    readonly head: ChangesHead | null
    /** Top-level directory of the worktree the files were read in for `head`, or null when they come from its commits. */
    readonly worktree: string | null
    /** Name of what the `branch` scope compared with; null for other scopes. */
    readonly base: string | null
    /** Untracked files left out. */
    readonly omitted: number
  }
  | {
    readonly kind: 'change'
    readonly files: readonly ForgeDiffFile[]
    /** Binding URL of the change request. */
    readonly url: string
    /** Commit the files end at: the head, the last chosen commit, or the commit they go up to; it supplies unchanged lines. */
    readonly headSha: string
    /** Commits the files cover, or null for the whole change request. */
    readonly commits: ForgeChangeCommits | null
    /** Commits the checkout's branch has beyond the head, or null. */
    readonly localAhead: number | null
    /** Web page of each file at the head. */
    readonly fileUrls: Readonly<Record<string, string>>
    /** The code host's viewed marks of the whole change request, or null when the browser keeps the marks. */
    readonly viewed: HostViewed | null
  }

/** Why the code host did not take a review write, and whether it may have applied it. */
interface WriteRefusal {
  readonly message: string
  readonly unknown: boolean
}

/** Unchanged lines and expanded gaps belong to one comparison. A local checkout can change between reads. */
interface Expansion {
  readonly source: string | Extract<ChangesData, { kind: 'local' }> | null
  readonly texts: Readonly<Record<string, readonly string[] | 'loading'>>
  readonly open: Readonly<Record<string, ReadonlyMap<number, GapReveal>>>
}

/** Files whose hunks draw more lines show the large-file notice until revealed. */
const LARGE_FILE_LINES = 1000

/** Lines the files above may change before a file starts collapsed. */
const OPEN_LINES = 5000

const NO_GAPS: ReadonlyMap<number, GapReveal> = new Map()

const NO_FOLDS: ReadonlyMap<string, { readonly hunks: ReadonlySet<number>; readonly lens: string }> = new Map()

const NO_PATHS: ReadonlySet<string> = new Set()

const NO_COMMITS: ReadonlySet<string> = new Set()

const NO_ANNOTATIONS: ViewAnnotations = new Map()

/** The toolbar row's close action, which has no menu to close. */
function noop(): void {}

const SCOPE_LABEL: Record<ScopeKind, ForgePanelKey> = {
  branch: 'diff.scope.branch',
  uncommitted: 'diff.scope.uncommitted',
  unstaged: 'diff.scope.unstaged',
  staged: 'diff.scope.staged',
}

const SCOPE_NOTE: Record<Exclude<ScopeKind, 'branch'>, ForgePanelKey> = {
  uncommitted: 'diff.scopeNote.uncommitted',
  unstaged: 'diff.scopeNote.unstaged',
  staged: 'diff.scopeNote.staged',
}

/** Failures with their own message; any other failure offers a retry. */
const FAILURE: Partial<Record<string, ForgePanelKey>> = {
  'forgePanel/not-a-checkout': 'checkout.none',
  'forgePanel/no-fork-point': 'diff.noForkPoint',
  'forgePanel/diff-too-large': 'diff.tooLarge',
  'forgePanel/filter-config-failed': 'diff.filterConfigFailed',
  'forgePanel/commits-missing': 'commits.missing',
  'forgePanel/commits-not-linear': 'commits.notLinear',
}

/** Git's name for the checked-out commit, shown for a checkout that has neither a branch nor a commit yet. */
const GIT_HEAD = 'HEAD'

/** Failures of a chosen base branch, which offer the automatic fork point instead of a retry. */
const BASE_FAILURE: Partial<Record<string, ForgePanelKey>> = {
  'forgePanel/base-missing': 'diff.baseMissing',
  'forgePanel/no-fork-point': 'diff.baseUnrelated',
}

/**
 * Explain a failure of the `branch` scope that its chosen base branch caused.
 * @param failed - code of the failed read, or null.
 * @param base - branch the read compared with, or null for the automatic fork point and other scopes.
 * @param t - forge panel copy.
 * @returns the message naming the branch, or undefined for another failure or without a chosen branch.
 */
function baseFailureOf(failed: string | null, base: ForgeBaseBranch | null, t: Translate): string | undefined {
  const key = failed === null ? undefined : BASE_FAILURE[failed]
  return key === undefined || base === null ? undefined : t(key, { base: base.name })
}

/**
 * Read the changes a view shows. The whole change request also reads the host's viewed marks at the head of the latest
 * status, beside the diff; marks read at another head refuse the read as the diff refuses a moved head.
 * @param source - local changes or a change request.
 * @param scope - local scope to read.
 * @param localHead - the branch the local scope shows in place of the Session's checked-out one, or null.
 * @param commits - chosen commits of a change request, or null for all of it.
 * @param head - head commit of the change request's latest status, or null.
 * @param fresh - whether the viewed marks are read from the code host although the host keeps some, as after a refresh.
 * @param reads - the Remote reads.
 * @param signal - cancellation of the reads.
 * @returns the changes, or why they could not be read.
 */
async function readChanges(
  source: ChangesSource,
  scope: ForgeLocalScope,
  localHead: ChangesHead | null,
  commits: ForgeChangeCommits | null,
  head: string | null,
  fresh: boolean,
  reads: Pick<ChangesTabInjected, 'localDiff' | 'changeRequestDiff' | 'changeRequestViewed'>,
  signal: AbortSignal,
): Promise<RemoteResult<ChangesData>> {
  if (source.kind === 'local') {
    const result = await reads.localDiff(scope, signal)
    if (!result.ok) return result
    const { files, base, omitted, worktree } = result.value
    return { ok: true, value: { kind: 'local', files, scope, head: localHead, worktree: worktree ?? null, base, omitted } }
  }
  const [result, marks] = await Promise.all([
    reads.changeRequestDiff(source.url, commits, signal),
    commits === null && head !== null && head !== '' ? reads.changeRequestViewed(source.url, head, fresh, signal) : Promise.resolve(null),
  ])
  if (!result.ok) return result
  if (marks !== null && !marks.ok && marks.error.code === 'forgePanel/stale-head') return marks
  const { files, headSha, localAhead, fileUrls } = result.value
  const viewed = hostViewedOf(marks, headSha)
  return { ok: true, value: { kind: 'change', files, url: source.url, headSha, commits, localAhead, fileUrls, viewed } }
}

/** The sentence that says what restoring a file of the `unstaged` scope does to it. */
function restoreCopyOf(file: ForgeDiffFile): ForgePanelKey {
  return file.untracked ? 'diff.restore.untracked' : file.status === 'deleted' ? 'diff.restore.deleted' : 'diff.restore.modified'
}

/** The ref that identifies a comparison: the chosen base branch, or null for the automatic fork point and other scopes. */
function baseRefOf(scope: ForgeLocalScope): string | null {
  return scope.kind === 'branch' ? scope.base : null
}

/** The consecutive commits among a tab's chosen commits, or null for all commits and for changes up to one commit. */
function rangeOf(commits: ForgeChangeCommits | null): ForgeCommitRange | null {
  return commits !== null && 'from' in commits ? commits : null
}

/** The commits a local scope shows, or null for all of them and for scopes other than `branch`. */
function commitsOf(scope: ForgeLocalScope): ForgeCommitRange | null {
  return scope.kind === 'branch' ? scope.commits : null
}

/**
 * The source review comments on loaded changes record: the change request head, or the local scope with its base and,
 * for another branch than the Session's checked-out one, that branch with the worktree the changes were read in.
 * Changes up to a commit are the whole change request as that commit ended it, so they record that commit as the head.
 */
function reviewSourceOf(data: ChangesData): ReviewSource {
  if (data.kind === 'change') return { kind: 'change', url: data.url, headSha: data.headSha, commits: rangeOf(data.commits) }
  const head: ReviewHead | undefined = data.head === null ? undefined : { key: data.head.ref, name: data.head.name, root: data.worktree }
  return {
    kind: 'local', scope: data.scope.kind, base: data.base, baseRef: baseRefOf(data.scope), commits: commitsOf(data.scope),
    ...(head === undefined ? {} : { head }),
  }
}

/**
 * Identity of a diff source for viewed marks: the change request or local scope with its base ref and chosen commits,
 * and the head while it is not the Session's own checkout, whose marks keep the identity they had before heads.
 * A change request's marks stay across head commits, so a file whose change a new push altered reads as changed.
 */
function viewedSourceOf(source: ReviewSource): string {
  if (source.kind === 'change') return JSON.stringify(['change', source.url, source.commits])
  const local = ['local', source.scope, source.baseRef, source.commits]
  return JSON.stringify(source.head === undefined ? local : [...local, source.head.key])
}

/**
 * The files that start expanded: every file not marked viewed until those above it change more than {@link OPEN_LINES} lines.
 * @param files - every file in display order.
 * @param marks - the viewed marks when the files loaded.
 * @returns the paths of the expanded files.
 */
function initiallyOpen(files: readonly ForgeDiffFile[], marks: ViewedMarks): ReadonlySet<string> {
  const open = new Set<string>()
  let above = 0
  for (const file of files) {
    if (above > OPEN_LINES) break
    if (viewedStateOf(marks, file.path, file.digest) === 'viewed') continue
    open.add(file.path)
    above += drawnLines(file)
  }
  return open
}

/** Whether a file shows under a layer while test files hide or not, and among the files a filter lens keeps when one applies. */
function shownBy(
  file: ForgeDiffFile, lens: ChangesLens, hideTests: boolean, kept: Readonly<Record<string, ForgeLensKeep>> | null = null,
): boolean {
  return !(hideTests && file.layer === 'test') && (lens === 'all' || file.layer === lens)
    && (kept === null || Object.hasOwn(kept, file.path))
}

/** What a rename badge names: the old file name, or the old path when only the directory changed. */
function renamedFrom(previous: string, path: string): string {
  const name = pathPartsOf(previous).name
  return name === pathPartsOf(path).name ? previous : name
}

/** The hover text of a file's path: both paths of a renamed file, else the path. */
function pathTooltipOf(file: ForgeDiffFile, t: Translate): string {
  return file.status === 'renamed' && file.previousPath !== null ? t('diff.renamedPath', { from: file.previousPath, path: file.path }) : file.path
}

/** The badge after a path and the letter a narrow view draws in its place. */
interface FileBadge {
  readonly text: string
  /** Git's status letter for the change, or `U` for an untracked file as editors mark it; the same in every language. */
  readonly letter: string
}

/** The badge after a path: how the file changed, and whether a branch view's file is untracked. */
function badgeOf(file: ForgeDiffFile, data: ChangesData, t: Translate): FileBadge {
  const parts: string[] = []
  let letter = ''
  if (file.status === 'added') {
    parts.push(t('diff.newFile'))
    letter = 'A'
  } else if (file.status === 'deleted') {
    parts.push(t('diff.deletedFile'))
    letter = 'D'
  } else if (file.status === 'renamed' && file.previousPath !== null) {
    parts.push(t('diff.renamed', { from: renamedFrom(file.previousPath, file.path) }))
    letter = 'R'
  }
  if (file.untracked && data.kind === 'local' && data.scope.kind === 'branch') {
    parts.push(t('diff.badgeUncommitted'))
    letter = 'U'
  }
  return { text: parts.join(' · '), letter }
}

/**
 * Fold a header row for as long as it shows: its names shorten first, then its controls take their compact forms.
 * @returns the ref of the row.
 */
function useHeaderFold(): RefObject<HTMLDivElement | null> {
  const row = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    /* v8 ignore next -- a header renders its row whenever it renders */
    if (row.current === null) return
    return observeHeaderFold(row.current)
  }, [])
  return row
}

function ChangeHeader({ url, entry, status, openLink, commitMenu, reviewCount, reviewDisabled, onReview, t }: {
  readonly url: string
  /** The change request's panel entry; undefined before the panel names it and while the tab is hidden, which reads no panel state. */
  readonly entry: ChangeRequestEntry | undefined
  /** What the status control needs, or undefined for a view without one. */
  readonly status: ChangeStatusFacts | undefined
  /** Commit picker left of the review button. */
  readonly commitMenu: ReactNode
  readonly reviewCount: number
  readonly reviewDisabled: boolean
  readonly onReview: () => void
  readonly openLink: (url: string) => void
  readonly t: Translate
}): ReactNode {
  const snapshot = entry?.snapshot ?? null
  const number = numberOf(entry ?? { ref: null, url })
  const tone = toneOf(snapshot)
  const href = snapshot === null ? url : snapshot.url
  const row = useHeaderFold()
  const title = snapshot === null ? url : snapshot.title
  return (
    <div ref={row} className={css.header}>
      <ChangeRequestGlyph tone={tone} label={t('change.stateAria', { state: t(TONE_LABEL[tone]) })} />
      <span className={css.headerName}>
        <Tooltip label={title} side="bottom" portal delayMs={500} maxWidth={360} onlyWhenClipped>
          <span className={css.headerTitle} data-fold-floor="">{title}</span>
        </Tooltip>
        {number !== null && <span className={css.headerNumber}>{t('change.number', { number })}</span>}
      </span>
      <span className={css.headerEnd}>
        {/* A hidden tab has no entry, so the control unmounts there with its open panel and the menus of its blocks. */}
        {status !== undefined && entry !== undefined && snapshot !== null && (
          <ChangeStatus entry={entry} snapshot={snapshot} {...status} t={t} />
        )}
        {commitMenu}
        <Button size="sm" variant="outline" className={css.headerAction} disabled={reviewDisabled} onClick={onReview}>
          {t('review.submit')}{reviewCount > 0 ? ` (${reviewCount})` : ''}
        </Button>
      </span>
      <Tooltip label={t('change.viewOn')} side="bottom" delayMs={500}>
        <button type="button" className={css.tool} aria-label={t('change.viewOn')} onClick={() => { openLink(href) }}>
          <ForgeGlyph forge={entry?.forge?.forge ?? null} />
        </button>
      </Tooltip>
    </div>
  )
}

/**
 * The local view's header: the head picker, then for the `branch` scope the base branch picker, whose menu says
 * whether uncommitted changes count; for another scope, what it compares. Writes and the create button belong to the
 * Session's own checkout.
 */
function LocalHeader({
  state, scope, head, headMissing, base, baseLabel, missing, visible, diffBases, chooseHead, choose, commitMenu, bulk, createChangeRequest,
  t,
}: {
  readonly state: ChangesPanelState | null
  /** Commit picker of the `branch` scope, left of the create button. */
  readonly commitMenu: ReactNode
  /** The write of every shown file that the scope offers, or null for a scope, head, or Session without writes. */
  readonly bulk: { readonly label: string; readonly disabled: boolean; readonly run: () => void } | null
  readonly scope: ScopeKind
  /** The branch the view shows in place of the Session's checked-out one, or null for the Session's own checkout. */
  readonly head: ChangesHead | null
  /** Whether the chosen head no longer exists. */
  readonly headMissing: boolean
  readonly base: ForgeBaseBranch | null
  /** Name of the base another head's loaded `branch` scope compared with, or null before it loaded; the panel names the own checkout's. */
  readonly baseLabel: string | null
  /** Whether the chosen base branch no longer exists. */
  readonly missing: boolean
  readonly visible: boolean
  readonly diffBases: ChangesTabInjected['diffBases']
  readonly chooseHead: (head: ChangesHead | null) => void
  readonly choose: (base: ForgeBaseBranch | null) => void
  readonly createChangeRequest: () => void
  readonly t: Translate
}): ReactNode {
  const creatable = head === null && state !== null && state.repository !== null && openChangeRequestOf(state) === undefined
  const checkout = state?.checkout.state === 'ready' ? state.checkout.checkout : null
  const headRef = head?.ref ?? null
  const listBases = useCallback((query: string, signal: AbortSignal) => diffBases(headRef, query, signal), [diffBases, headRef])
  // Branches a reader can show: every branch but the one the Session has checked out, which is its own checkout's row.
  const listHeads = useCallback((query: string, signal: AbortSignal) => diffBases(null, query, signal), [diffBases])
  // A branch that no worktree has checked out is read from its commits; a checkout's comparison counts its uncommitted changes.
  const committedOnly = head !== null && head.worktree === null
  const baseNote = t(committedOnly ? 'diff.base.noteCommitted' : 'diff.base.note')
  // The base the automatic choice compares with: the panel's for the Session's own checkout, else the one the diff was read with.
  const automaticBase = head === null ? state?.local?.base : baseLabel
  const row = useHeaderFold()
  return (
    <div ref={row} className={css.header}>
      <span className={css.headerIcon}><IconBranchOutlineRegular size={15} /></span>
      <HeadMenu chosen={head} own={checkout?.branch ?? checkout?.commit ?? GIT_HEAD} missing={headMissing} visible={visible}
        list={listHeads} choose={chooseHead} t={t} />
      {scope === 'branch' ? <>
        <span className={css.headerArrow} aria-hidden="true">→</span>
        <BaseMenu chosen={base} label={base?.name ?? automaticBase ?? t('diff.base.automatic')}
          missing={missing} note={baseNote}
          visible={visible} list={listBases} choose={choose} t={t} />
      </> : (
        <Tooltip label={t(SCOPE_NOTE[scope])} side="bottom" portal delayMs={500} onlyWhenClipped>
          <span className={css.headerNote}>{t(SCOPE_NOTE[scope])}</span>
        </Tooltip>
      )}
      {(scope === 'branch' || creatable || bulk !== null) && <span className={css.headerEnd} data-forge-header-buttons={scope === 'branch' ? undefined : ''}>
        {scope === 'branch' && commitMenu}
        {bulk !== null && (
          <Button size="sm" variant="outline" className={css.headerAction} disabled={bulk.disabled} data-forge-write-all="" onClick={bulk.run}>{bulk.label}</Button>
        )}
        {creatable && (
          // The tooltip names the button only in its icon form, where the label is cut off.
          <Tooltip label={t('changes.local.create')} side="bottom" align="end" portal delayMs={500} onlyWhenClipped>
            <Button size="sm" variant="outline" className={clsx(css.headerAction, css.compactable)} onClick={createChangeRequest}>
              <span className={css.compactIcon} aria-hidden="true"><ChangeRequestGlyph tone="open" tinted={false} size={15} /></span>
              <span className={css.compactText}>{t('changes.local.create')}</span>
            </Button>
          </Tooltip>
        )}
      </span>}
    </div>
  )
}

function ScopeMenu({ scope, choose, t }: {
  readonly scope: ScopeKind
  readonly choose: (scope: ScopeKind) => void
  readonly t: Translate
}): ReactNode {
  const [open, setOpen] = useState(false)
  const close = useCallback((): void => { setOpen(false) }, [])
  const select = useCallback((id: string): void => {
    setOpen(false)
    choose(id as ScopeKind)
  }, [choose])
  const items: MenuEntry[] = [
    { id: 'uncommitted', label: t(SCOPE_LABEL.uncommitted) },
    { id: 'unstaged', label: t(SCOPE_LABEL.unstaged) },
    { id: 'staged', label: t(SCOPE_LABEL.staged) },
    { type: 'separator', id: 'separator' },
    { id: 'branch', label: t(SCOPE_LABEL.branch) },
  ]
  return (
    <Menu
      open={open}
      portal
      align="start"
      dense
      autoFocus
      selectedId={scope}
      items={items}
      onClose={close}
      onSelect={select}
      anchor={(
        <button type="button" className={css.select} aria-haspopup="menu" aria-expanded={open} data-forge-scope={scope}
          onClick={() => { setOpen(value => !value) }}>
          {t(SCOPE_LABEL[scope])}
          <IconChevronDownOutlineRegular size={12} />
        </button>
      )}
    />
  )
}

function Notice({ children, action }: { readonly children: ReactNode; readonly action?: ReactNode }): ReactNode {
  return (
    <div className={css.notice} role="status">
      <IconInfoOutlineRegular size={14} />
      <span>{children}</span>
      {action}
    </div>
  )
}


function OrphanReviews({ path, actions, t }: PropsLocale<typeof NS> & {
  readonly path: string
  readonly actions: ReviewActions
}): ReactNode {
  const state = useFileReview(actions, path)
  return <section className={css.reviewFile} data-forge-review-file={path}>
    <h3>{path}</h3>
    {state.threads.map(thread => <ReviewThread key={thread.key} thread={thread}
      actions={actions} locked={state.locked} outdated t={t} />)}
  </section>
}

/**
 * Render the changes tab of one Session.
 * @param props - tab information, the tab's choices, the panel snapshot hook, reads and actions, and copy.
 * @returns the view body.
 */
export function ChangesTab({
  useTabInfo, sessionId, usePanel, useAnnotations, useLocale, useMediaQuery, changeActions, ...props
}: ChangesTabProps): ReactNode {
  const { tab } = useTabInfo()
  const locale = useLocale(value => value)
  const coarsePointer = useMediaQuery('(pointer: coarse)')
  const { openLink } = props
  const status = useMemo(() => ({ locale, coarsePointer, actions: { ...changeActions, openLink } }),
    [locale, coarsePointer, changeActions, openLink])
  const target = useMemo(() => parseChangesAddress(tab.contentId), [tab.contentId])
  if (target === undefined) throw new Error(`forge-panel: not a changes address "${tab.contentId}"`)
  const snapshot = usePanel(tab.visible ? 'visible' : 'inactive')
  const annotations = useAnnotations(tab.contentId)
  const tabActions = tab.actions
  const openFile = useCallback((path: string) => {
    tabActions.openResource(fileAddressFor(sessionId, undefined, path))
  }, [tabActions, sessionId])
  return <ChangesView {...props} tab={tab} source={target.source} target={target} snapshot={snapshot} annotations={annotations}
    openFile={openFile} status={status} />
}

/**
 * Render the changes of a Session's checkout or of one change request.
 * @param props - tab facts, what the view shows, the view's choices, the panel facts, reads and actions, and copy.
 * @returns the view body.
 */
export function ChangesView({
  tab, source, target: viewTarget, toolbarRefresh = true, snapshot, annotations: viewAnnotations, openFile, quoteCopy, reviewQueueId,
  status, useStore,
  actions, reconnect,
  localDiff,
  localWrite, diffBases, localText,
  localCommits, changeRequestDiff, changeRequestText, changeRequestCommits, changeRequestReview, changeRequestReviewWrite, viewedFiles,
  changeRequestViewed, setFileViewed, openLink, copyPath, createChangeRequest, addReviewToInput, addThreadToInput, reviewQueue,
  submitReview, report, useLenses, useExtensions, changesLens, renderSlot, t: translate,
}: ChangesViewProps): ReactNode {
  const { navigation, signal } = tab
  const state = snapshot?.state ?? null
  const entry = source.kind === 'change' ? state?.changeRequests.find(item => item.url === source.url) : undefined
  const { t, host: hostCopy } = useForgeCopy(translate, source.kind === 'change' ? source.url : null, entry?.forge ?? null)
  const queue = reviewQueue(reviewQueueId === undefined ? tab : { id: reviewQueueId, signal: tab.signal })
  useSyncExternalStore(queue.subscribe, queue.getStatus)
  const reviewState = queue.getSnapshot()
  const [reviewOpen, setReviewOpen] = useState(false)
  const [reviewBusy, setReviewBusy] = useState(false)
  useEffect(() => { if (!tab.visible) setReviewOpen(false) }, [tab.visible])
  const reviewRunning = useRef(false)
  const [reviewError, setReviewError] = useState<string | null>(null)
  const publishReview = async (
    url: string, request: ForgeReviewRequest, complete: (url: string) => boolean,
  ): Promise<string | undefined> => {
    if (reviewRunning.current || !queue.begin(request)) return t('review.saveFailed')
    reviewRunning.current = true
    setReviewBusy(true)
    setReviewError(null)
    try {
      const response = await submitReview(url, request)
      if (!response.ok || (!response.value.ok && response.value.code === 'unknown')) {
        setReviewError(t('review.unknown'))
        return t('review.unknown')
      }
      const result = response.value
      if (!result.ok) {
        queue.finish(false)
        const message = result.code === 'stale' ? t('review.stale') : result.code === 'unsupported'
          ? t('review.unsupported') : t('review.failed', { message: result.message })
        setReviewError(message)
        return message
      }
      if (!complete(result.url)) return t('review.unknown')
      if (request.kind === 'review') report('review.submitted', { tone: 'success' })
      else report('review.published', { tone: 'success', params: hostCopy })
      if (request.kind === 'review') setReviewOpen(false)
      return undefined
    } catch (_error) {
      setReviewError(t('review.unknown'))
      return t('review.unknown')
    } finally {
      reviewRunning.current = false
      setReviewBusy(false)
    }
  }
  // Every write that may have changed the threads reads them again; writes run one at a time, so a write that starts a
  // pending review settles before the next write looks for one.
  const [reviewRevision, setReviewRevision] = useState(0)
  const writing = useRef<Promise<unknown>>(Promise.resolve())
  /**
   * Send one write after the earlier ones.
   * @returns undefined once the host took it, else its message and whether its outcome is unknown.
   */
  const sendWrite = (url: string, write: ForgeReviewWrite): Promise<WriteRefusal | undefined> => {
    const run = async (): Promise<WriteRefusal | undefined> => {
      const response = await changeRequestReviewWrite(url, write)
      if (!response.ok) {
        if (response.error.code === 'forgePanel/not-bound') {
          return { message: t('thread.writeFailed', { message: response.error.message }), unknown: false }
        }
        setReviewRevision(value => value + 1)
        return { message: t('thread.writeUnknown'), unknown: true }
      }
      const result = response.value
      if (result.ok) {
        setReviewRevision(value => value + 1)
        return undefined
      }
      switch (result.code) {
        case 'unsupported': return { message: t('thread.writeUnsupported'), unknown: false }
        case 'failed':
          setReviewRevision(value => value + 1)
          return { message: t('thread.writeFailed', { message: result.message }), unknown: false }
        case 'stale': return { message: t('thread.writeStale'), unknown: false }
        case 'unknown':
          setReviewRevision(value => value + 1)
          return { message: t('thread.writeUnknown'), unknown: true }
        /* v8 ignore next -- closed ForgeReviewWriteResult code union exhaustiveness guard */
        default: return assertNever(result.code, 'ForgeReviewWriteResult.code')
      }
    }
    const next = writing.current.then(run, run)
    writing.current = next
    return next
  }
  const writeReview = async (url: string, write: ForgeReviewWrite): Promise<string | undefined> => (await sendWrite(url, write))?.message
  const choices = useStore(store => store.byTab[tab.id])
  const [wanted, setWanted] = useState<Wanted | null>(null)
  const [treeState, setTreeState] = useState<ChangedFilesState>({ query: '', collapsed: {}, selected: null })
  const [treePosition, setTreePosition] = useState<FileTreePosition>('left')
  const [treeWidth, setTreeWidth] = useState(0)
  // The lens's labels set the least width of the tree they sit above.
  const [lensWidth, setLensWidth] = useState(0)
  const treeId = useId()
  const [chosen, setChosen] = useState<Readonly<Record<string, boolean>>>({})
  // Each navigation applies once; its file, if it names one, opens and scrolls into view.
  useEffect(() => {
    if (choices?.navigated === navigation.revision) return
    actions.navigated(tab.id, navigation.revision)
    // Every tab of this kind is a `forge-changes` resource address, so its params are that type's; the union is
    // narrowed on the field read, not validated.
    const params = navigation.params
    const lensParam = params !== undefined && 'lens' in params ? params.lens : undefined
    if (lensParam !== undefined) actions.filtered(tab.id, lensParam)
    const path = params !== undefined && 'path' in params ? params.path : undefined
    if (path === undefined) return
    setTreeState(value => ({ ...value, selected: path }))
    setChosen(value => ({ ...value, [path]: true }))
    setWanted({ path, center: null })
  }, [choices, navigation.revision, navigation.params, actions, tab.id])
  // The tab's choices end with its record.
  useEffect(() => {
    const unmounted = new AbortController()
    signal.addEventListener('abort', () => { actions.forget(tab.id) }, { once: true, signal: unmounted.signal })
    return () => { unmounted.abort() }
  }, [signal, actions, tab.id])
  const [attempt, setAttempt] = useState(0)
  useEffect(() => tab.actions.bindCommands({ refresh: () => { setAttempt(value => value + 1) } }), [tab.actions])
  const scope = choices?.scope ?? 'branch'
  const base = choices?.base ?? null
  const chosenCommits = choices?.commits ?? null
  const lens = choices?.lens ?? 'all'
  const hideTests = choices?.hideTests ?? false
  // The branch local changes show in place of the Session's checked-out one; a change request view has none.
  const localHead = source.kind === 'local' ? choices?.head ?? null : null
  const headRef = localHead?.ref ?? null
  // The Session's own checkout names no head, so its scopes keep the identity they had before heads.
  const localScope = useMemo((): ForgeLocalScope => {
    const shown = headRef === null ? {} : { head: headRef }
    return scope === 'branch' ? { kind: 'branch', ...shown, base: base?.ref ?? null, commits: rangeOf(chosenCommits) } : { kind: scope, ...shown }
  }, [scope, headRef, base, chosenCommits])
  // Other plugins contribute to the Session's own local changes; another head shows without their slots and annotations.
  const target = localHead === null ? viewTarget : null
  const changeCommits = source.kind === 'change' ? chosenCommits : null
  const changeUrlOf = source.kind === 'change' ? source.url : ''
  const listChangeCommits = useCallback(
    (signal: AbortSignal) => changeRequestCommits(changeUrlOf, signal), [changeRequestCommits, changeUrlOf],
  )
  const baseRef = base?.ref ?? null
  const listLocalCommits = useCallback(
    (signal: AbortSignal) => localCommits(headRef, baseRef, signal), [localCommits, headRef, baseRef],
  )
  const split = choices?.split ?? true
  const wrap = choices?.wrap ?? true
  // A read starts once the panel state arrives and again when what it describes moves. A change request's read
  // also waits for the first status of the panel stream, which names the head the Host reads at, unless no provider
  // serves it or its first poll failed; until then the entry may show a snapshot the Host kept from an earlier stream.
  const pending = entry !== undefined && entry.ref !== null && entry.update === null
  const head = pending ? null : entry?.snapshot?.headSha ?? ''
  // An accepted review change the host announced, from any plugin, reads a change request's viewed marks again.
  const hostRevision = entry?.reviewRevision ?? 0
  const version = state === null ? null : source.kind === 'local' ? `${scope}\n${JSON.stringify(state.local)}`
    : head === null ? null : `${head}\n${hostRevision}`
  const headCommit = state !== null && state.checkout.state === 'ready' ? state.checkout.checkout.commit : null
  // The commits change with the head of a change request, with the local HEAD, branch, or base, and on a refresh.
  const commitsVersion = `${attempt}\n${source.kind === 'local'
    ? `${headRef ?? ''}\n${baseRef ?? ''}\n${headCommit ?? ''}\n${JSON.stringify(state?.local ?? null)}` : head ?? ''}`
  const dataKey = source.kind === 'local' ? JSON.stringify(localScope) : `change\n${JSON.stringify(changeCommits)}`
  const [loaded, setLoaded] = useState<{ readonly key: string; readonly data: ChangesData } | null>(null)
  const [failure, setFailure] = useState<{ readonly key: string; readonly code: string } | null>(null)
  // Commits the code host answered it does not have when the reader opened a thread written on them. Threads written on
  // them are lost and open in their file's outdated section; a refresh forgets the commits, so the host is asked again.
  const [goneAt, setGoneAt] = useState<{ readonly attempt: number; readonly commits: ReadonlySet<string> }>(
    { attempt, commits: NO_COMMITS })
  const gone = goneAt.attempt === attempt ? goneAt.commits : NO_COMMITS
  // Names the read the inputs ask for; it is in flight until `finished` matches it.
  const read = version === null ? null : `${dataKey}\n${navigation.revision}\n${attempt}\n${version}`
  const [finished, setFinished] = useState<string | null>(null)
  // A change request read refused because the head moved past its status stays in flight until a status later than
  // the one the read started with arrives; one that arrived during the read starts the next read at once.
  const statusAt = entry?.update?.fetchedAt ?? null
  const latestStatusAt = useRef(statusAt)
  useEffect(() => { latestStatusAt.current = statusAt }, [statusAt])
  const [refused, setRefused] = useState<{ readonly read: string; readonly statusAt: number | null } | null>(null)
  const waiting = refused !== null && refused.read === read && refused.statusAt === statusAt
  // The refresh whose read finished last; until the read of a later refresh finishes, reads skip the viewed marks the
  // host keeps, which marks changed on the code host itself leave unchanged.
  const finishedAttempt = useRef(attempt)
  useEffect(() => {
    if (!tab.visible || read === null || read === finished || waiting) return
    const controller = new AbortController()
    const readAt = latestStatusAt.current
    const fresh = finishedAttempt.current !== attempt
    const reads = { localDiff, changeRequestDiff, changeRequestViewed }
    void readChanges(source, localScope, localHead, changeCommits, head, fresh, reads, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return
        if (!result.ok && result.error.code === 'forgePanel/stale-head') {
          setRefused({ read, statusAt: readAt })
          setFailure(null)
          return
        }
        // The code host does not have the commit the changes go up to, which a thread written on it named: the view
        // returns to all commits, where that thread stays in its file's outdated section and the pending jump ends.
        if (!result.ok && result.error.code === 'forgePanel/commits-missing' && changeCommits !== null && 'upTo' in changeCommits) {
          const commit = changeCommits.upTo
          setGoneAt(value => ({ attempt, commits: new Set([...value.attempt === attempt ? value.commits : [], commit]) }))
          actions.committed(tab.id, null)
          live.current.report('toast.commitGone', { params: { commit: commit.slice(0, 7) } })
          return
        }
        // The worktree that had the shown branch checked out is gone, so the tab falls back to the branch's commits,
        // read again because what it loaded for the `branch` scope counted that worktree's files.
        if (!result.ok && result.error.code === 'forgePanel/no-working-tree') {
          setFinished(null)
          setLoaded(null)
          actions.rooted(tab.id, null)
          return
        }
        finishedAttempt.current = attempt
        setFinished(read)
        if (result.ok) {
          setLoaded({ key: dataKey, data: result.value })
          setFailure(null)
          // A worktree added or removed since the branch was listed decides which scopes the branch has.
          if (result.value.kind === 'local' && localHead !== null && result.value.worktree !== localHead.worktree) {
            actions.rooted(tab.id, result.value.worktree)
          }
        } else {
          setFailure({ key: dataKey, code: result.error.code })
        }
      })
    return () => { controller.abort() }
  }, [tab.visible, tab.id, actions, read, refused, waiting, source, localScope, localHead, changeCommits, head, attempt, dataKey, localDiff,
    changeRequestDiff, changeRequestViewed])
  const data = loaded !== null && loaded.key === dataKey ? loaded.data : null
  // Threads show only while they were read at the head of the latest status and, for the whole change request, at
  // the head the shown diff was read at, so their positions number the shown files.
  const prHead = pending ? null : entry?.snapshot?.headSha ?? null
  const prAuthor = entry?.snapshot?.author ?? null
  const threadRead = useThreadRead({ visible: tab.visible, url: source.kind === 'change' ? source.url : null, head: prHead,
    updatedAt: entry?.snapshot?.updatedAt ?? null, statusAt, attempt, revision: reviewRevision + hostRevision, read: changeRequestReview })
  // While other commits of the change request load, its threads stay placed in the changes shown before, so the thread
  // list and its toolbar button stay where they are, with the list's scroll position, instead of leaving and coming back.
  const threadsOn = data ?? (loaded?.data.kind === 'change' && source.kind === 'change' && loaded.data.url === source.url ? loaded.data : null)
  const review = threadsOn?.kind === 'change' && threadRead.review !== null && threadRead.review.headSha === prHead
    && (threadsOn.commits !== null || threadsOn.headSha === prHead) ? threadRead.review : null
  const placed = usePlacedThreads(review,
    threadsOn?.kind === 'change' ? { head: prHead ?? '', end: threadsOn.headSha, commits: threadsOn.commits, gone } : null)
  const [threadList, setThreadList] = useState<{
    readonly open: boolean
    readonly filter: ThreadFilter
    /** Whether the reader just opened the list and it has not taken the focus yet. */
    readonly claim: boolean
  }>({ open: false, filter: 'unresolved', claim: false })
  const threadsToggle = useRef<HTMLButtonElement>(null)
  const [focus, setFocus] = useState<ThreadFocus | null>(null)
  const allFiles = useMemo(() => filesInTreeOrder(changedFileTree(data?.files ?? [])), [data])
  // The thread list orders its files as the changes its threads are placed in do.
  const threadFiles = useMemo(() => data !== null || threadsOn === null ? allFiles : filesInTreeOrder(changedFileTree(threadsOn.files)),
    [data, threadsOn, allFiles])
  // A Host filter lens keeps files only once its result for the shown files arrived; until then every file shows.
  const extensions = useExtensions(current => current.state)
  const descriptions = useLenses(current => current)
  const hostLenses = extensions?.lenses ?? null
  const chosenLens = choices?.filterLens ?? null
  const activeEntry = chosenLens === null ? null : hostLenses?.find(item => item.id === chosenLens) ?? null
  const activeLens = activeEntry?.id ?? null
  const lensSource = useMemo((): ForgeLensRequest['source'] | null => data === null ? null
    : data.kind === 'local' ? { kind: 'local', scope: data.scope } : { kind: 'change', url: data.url, commits: data.commits }, [data])
  const filesVersion = useMemo(() => data === null ? null : lensVersion(data.files), [data])
  const [lensAttempt, setLensAttempt] = useState(0)
  const lensRun = useLensRun({
    visible: tab.visible, lens: activeEntry, source: lensSource, version: filesVersion, attempt: lensAttempt, open: changesLens,
  })
  const kept = lensRun.run.kind === 'ready' ? lensRun.run.files : null
  const files = useMemo(() => allFiles.filter(file => shownBy(file, lens, hideTests, kept)), [allFiles, lens, hideTests, kept])
  const countColumn = useMemo(() => countsColumn(files), [files])
  const lensCounts = useMemo(() => Object.fromEntries(LENSES.map(item => [item,
    allFiles.filter(file => shownBy(file, item, hideTests, kept)).length])) as Record<ChangesLens, number>, [allFiles, hideTests, kept])
  const lensTitle = (id: string): string => {
    const described = descriptions.find(item => item.id === id)
    return described === undefined ? id : described.title()
  }
  // The described lenses come in their described order, then the lenses no Client plugin describes, by their identity.
  const offered = hostLenses ?? []
  const lensChoices: readonly LensChoice[] = [
    ...descriptions.flatMap(item => offered.filter(entry => entry.id === item.id)),
    ...offered.filter(entry => !descriptions.some(item => item.id === entry.id)),
  ].map((entry) => {
    const result = lensRun.resultOf(entry)
    const count = result === undefined ? null : allFiles.filter(file => shownBy(file, lens, hideTests, result)).length
    return { id: entry.id, title: lensTitle(entry.id), count }
  })
  const chosenChoice = lensChoices.find(item => item.id === activeLens) ?? null
  // A lens the Host withdrew, as when its plugin unloaded, stops filtering; the reader is told once.
  const withdrawn = chosenLens !== null && hostLenses !== null && activeEntry === null ? chosenLens : null
  useEffect(() => {
    if (withdrawn === null) return
    actions.filtered(tab.id, null)
    report('filterLens.removed', { params: { lens: live.current.lensTitle(withdrawn) } })
  }, [withdrawn, actions, tab.id, report])
  const chooseLens = useCallback((next: string | null): void => { actions.filtered(tab.id, next) }, [actions, tab.id])
  // The hunks each kept file folds stay folded until the reader shows them for that file; a new result folds again.
  const [unfolded, setUnfolded] = useState<{ readonly kept: typeof kept; readonly paths: ReadonlySet<string> }>(
    { kept: null, paths: new Set() })
  const shownPaths = unfolded.kept === kept ? unfolded.paths : NO_PATHS
  const foldTitle = chosenChoice?.title ?? ''
  const folds = useMemo(() => {
    if (kept === null) return NO_FOLDS
    const map = new Map<string, { readonly hunks: ReadonlySet<number>; readonly lens: string }>()
    for (const file of allFiles) {
      const keep = kept[file.path]
      if (keep === undefined || shownPaths.has(file.path)) continue
      const hunks = foldedHunks(file.hunks, keep)
      if (hunks.size > 0) map.set(file.path, { hunks, lens: foldTitle })
    }
    return map
  }, [allFiles, kept, shownPaths, foldTitle])
  const annotations = (localHead === null ? viewAnnotations : undefined) ?? NO_ANNOTATIONS
  // Annotations wait for the Host's limit.
  const annotationLimit = extensions?.maxAnnotationsPerFile
  const shownSource = useMemo(() => data === null ? null : reviewSourceOf(data), [data])
  const viewedKey = shownSource === null ? '' : viewedSourceOf(shownSource)
  const localMarks = useSyncExternalStore(viewedFiles.subscribe, () => viewedFiles.marksOf(viewedKey))
  const hostOwner = useMemo(() => data?.kind === 'change' && data.viewed !== null
    ? { url: data.url, headSha: data.headSha, files: data.files, viewed: data.viewed } : null, [data])
  const host = useHostViewed(hostOwner, setFileViewed, (failure) => {
    if (failure.kind === 'stale') report('viewed.syncStale', { params: hostCopy })
    else if (failure.kind === 'unknown') report('viewed.syncUnknown', { params: { message: failure.message } })
    else report('viewed.syncFailed', { params: { ...hostCopy, message: failure.message } })
  })
  const marks = host?.marks ?? localMarks
  // Files marked viewed at their current change, which the file tree draws subdued.
  const viewedPaths = useMemo(() => new Set(files.filter(file => viewedStateOf(marks, file.path, file.digest) === 'viewed').map(file => file.path)),
    [files, marks])
  // The centered loader marks a first read; the toolbar's glyph turns only while shown changes are read again.
  const rereading = read !== null && finished !== read && data !== null
  const failed = failure !== null && failure.key === dataKey ? failure.code : null
  // Review marks can refresh while a file read is in flight. The commit supplies its text and the patch digests identify its gaps.
  const expansionSource = useMemo(() => data?.kind === 'change'
    ? JSON.stringify([data.url, data.headSha, data.commits, data.files.map(file => file.digest)])
    : data, [data])
  const [expansion, setExpansion] = useState<Expansion>({ source: null, texts: {}, open: {} })
  const current = expansion.source === expansionSource ? expansion : { source: expansionSource, texts: {}, open: {} }
  const latest = useRef(expansionSource)
  // Files whose new side was read ahead for highlighting in this comparison, each read at most once.
  const contextReads = useRef<{ readonly source: typeof expansionSource; readonly paths: Set<string> }>({ source: null, paths: new Set() })
  useLayoutEffect(() => { latest.current = expansionSource }, [expansionSource])
  const [revealed, setRevealed] = useState<ReadonlySet<string>>(new Set())
  // The line budget counts the files not marked viewed when the diff loads, so later marks leave it unchanged. A file stays
  // collapsed while it is marked viewed unless the reader expands it; a file whose change differs from its mark expands
  // like an unmarked one.
  const initial = useMemo(() => initiallyOpen(allFiles, marks), [allFiles])
  const expandedByDefault = (file: ForgeDiffFile): boolean => initial.has(file.path) && viewedStateOf(marks, file.path, file.digest) !== 'viewed'
  const isExpanded = (file: ForgeDiffFile): boolean => chosen[file.path] ?? expandedByDefault(file)
  const sections = useRef(new Map<string, HTMLElement>())
  const scrollport = useRef<HTMLDivElement | null>(null)
  const toolbarRow = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const row = toolbarRow.current
    /* v8 ignore next -- the toolbar row renders in every state of the view */
    if (row === null) return
    return observeToolbarFold(row)
  }, [])
  const reach = useMemo(() => new SectionReach(), [])
  const attachScrollport = useCallback((element: HTMLDivElement | null) => {
    scrollport.current = element
    reach.attach(element)
  }, [reach])
  // A short final file cannot align with the viewport top; retain its jump until the reader scrolls away.
  const jumpPosition = useRef<{ readonly data: ChangesData; readonly top: number } | null>(null)
  useLayoutEffect(() => {
    if (!tab.visible || wanted === null || data === null) return
    // A file the layer, the test switch, or the filter lens hides is shown before the view scrolls to it.
    const hidden = allFiles.find(file => file.path === wanted.path && !shownBy(file, lens, hideTests, kept))
    if (hidden !== undefined) {
      if (lens !== 'all') actions.lensed(tab.id, 'all')
      if (hideTests && hidden.layer === 'test') actions.toggledTests(tab.id)
      if (kept !== null && !Object.hasOwn(kept, hidden.path)) actions.filtered(tab.id, null)
      return
    }
    const { center } = wanted
    // A thread opened before these changes were read has no card in them when they lack its file, so it opens on the host.
    if (center !== null && !allFiles.some(file => file.path === wanted.path)) {
      if (center.url !== null) openLink(center.url)
      setWanted(null)
      return
    }
    // The browser's scroll anchoring keeps the section in place while the sections above it draw their lines.
    const section = sections.current.get(wanted.path)
    section?.scrollIntoView({ block: 'start' })
    // A thread the reader opened from the thread list or a file's unresolved count centers inside its file, which the jump
    // expanded and revealed; the jump ends here, so a later jump to the file stops at its header.
    if (center !== null) {
      /* v8 ignore next 4 -- a centered thread's file is drawn and its card unfolded, so both are found. */
      const card = [...section?.querySelectorAll<HTMLElement>('[data-forge-thread]') ?? []]
        .find(element => element.dataset.forgeThread === center.id)
      card?.scrollIntoView({ block: 'center' })
      if (center.focus) card?.focus({ preventScroll: true })
    }
    if (scrollport.current !== null) jumpPosition.current = { data, top: scrollport.current.scrollTop }
    setWanted(null)
  }, [tab.visible, wanted, data, allFiles, lens, hideTests, kept, actions, tab.id, openLink])
  const refresh = useCallback((): void => { setAttempt(value => value + 1) }, [])
  const writes = useLocalWrites({ localWrite, report, reread: refresh, rereading })
  // Staging and restoring act on the `unstaged` scope and unstaging on `staged`; in the other scopes a write could leave
  // the shown diff unchanged. Writes reach the Session's own checkout only, so another head offers none.
  const writeSide = data?.kind === 'local' && data.head === null && (data.scope.kind === 'unstaged' || data.scope.kind === 'staged')
    ? data.scope.kind : undefined
  const root = state !== null && state.checkout.state === 'ready' ? state.checkout.checkout.root : null
  // A chosen base branch that is gone or shares no history with HEAD offers the automatic fork point instead.
  const baseFailure = baseFailureOf(failed, source.kind === 'local' && scope === 'branch' ? base : null, t)
  // Configuration reads may recover after the user fixes Git settings or raises the output limit.
  const message = failed === null ? undefined : FAILURE[failed]
  const changeUrl = source.kind === 'change' ? entry?.snapshot?.url ?? source.url : null
  // The change request's own page, which the recheck of an unknown review outcome opens rather than the snapshot's.
  const recheckUrl = source.kind === 'change' ? source.url : null
  // A head that is gone offers the Session's own checkout instead of a retry.
  const headMissing = failed === 'forgePanel/head-missing' && localHead !== null
  const failureText = baseFailure ?? (headMissing ? t('diff.headMissing', { head: localHead.name }) : t(message ?? 'diff.error'))
  const retry = baseFailure === undefined && !headMissing && (message === undefined || failed === 'forgePanel/filter-config-failed')
  const chooseAutomaticBase = useCallback((): void => { actions.based(tab.id, null) }, [actions, tab.id])
  const backToOwnHead = useCallback((): void => { actions.headed(tab.id, null) }, [actions, tab.id])
  const showAllCommits = useCallback((): void => { actions.committed(tab.id, null) }, [actions, tab.id])
  const openChangeInBrowser = useCallback((): void => {
    /* v8 ignore next -- the control renders only once the change has a link */
    if (changeUrl !== null) openLink(changeUrl)
  }, [changeUrl, openLink])
  const recheckReview = useCallback((): void => {
    /* v8 ignore next -- the control renders only once a recheck link exists */
    if (recheckUrl !== null) openLink(recheckUrl)
  }, [openLink, recheckUrl])
  let automaticBase: ReactNode = false
  if (baseFailure !== undefined) {
    automaticBase = <Button size="sm" variant="outline" onClick={chooseAutomaticBase}>{t('diff.useAutomaticBase')}</Button>
  } else if (headMissing) {
    automaticBase = <Button size="sm" variant="outline" data-forge-head-own="" onClick={backToOwnHead}>{t('diff.head.back')}</Button>
  } else if (failed === 'forgePanel/commits-missing' || failed === 'forgePanel/commits-not-linear') {
    automaticBase = <Button size="sm" variant="outline" onClick={showAllCommits}>{t('commits.showAll')}</Button>
  }

  const update = (change: (value: Expansion) => Expansion): void => {
    setExpansion((previous) => {
      if (latest.current !== expansionSource) return previous
      return change(previous.source === expansionSource ? previous : { source: expansionSource, texts: {}, open: {} })
    })
  }
  const expand = (owner: ChangesData, file: ForgeDiffFile, index: number, expansion: GapExpansion): void => {
    const path = file.path
    update(value => ({ ...value, open: { ...value.open, [path]: revealGap(value.open[path], index, expansion) } }))
    if (current.texts[path] !== undefined) return
    update(value => ({ ...value, texts: { ...value.texts, [path]: 'loading' } }))
    const reading = owner.kind === 'local' ? localText(owner.scope, path) : changeRequestText(owner.url, owner.headSha, path)
    void reading.then((result) => {
      const lines = result.ok ? textLines(result.value) : undefined
      if (lines !== undefined && matchesHunks(lines, file.hunks)) {
        update(value => ({ ...value, texts: { ...value.texts, [path]: lines } }))
        return
      }
      if (result.ok) report('toast.expandStale')
      else report('toast.expandFailed', { params: { message: result.error.message } })
      update((value) => {
        const { [path]: _text, ...texts } = value.texts
        const { [path]: _open, ...open } = value.open
        return { ...value, texts, open }
      })
    })
  }
  /**
   * Read a local file's new side ahead of any expansion, once per comparison, so its rows can be highlighted with the
   * lines before them. A change request's files are not read for this, since each read costs a request to the code host.
   */
  const readContext = (owner: ChangesData, file: ForgeDiffFile): void => {
    const path = file.path
    if (owner.kind !== 'local') return
    if (contextReads.current.source !== expansionSource) contextReads.current = { source: expansionSource, paths: new Set() }
    if (contextReads.current.paths.has(path)) return
    contextReads.current.paths.add(path)
    void localText(owner.scope, path).then((result) => {
      const lines = result.ok ? textLines(result.value) : undefined
      // A read that fails or no longer matches leaves the file as it is, and an expansion reads it again and says why.
      if (lines === undefined || !matchesHunks(lines, file.hunks)) return
      update(value => value.texts[path] !== undefined ? value : { ...value, texts: { ...value.texts, [path]: lines } })
    })
  }
  const fileActions = (owner: ChangesData, file: ForgeDiffFile): DiffFileAction[] => {
    const list: DiffFileAction[] = [{ label: 'diff.copyPath', run: () => { copyPath(file.path) } }]
    if (file.status !== 'deleted') {
      if (owner.kind === 'local') {
        // The path names the Session's own working tree, which holds another head's file in another version or not at all.
        if (owner.head === null && root !== null && openFile !== undefined) {
          list.push({ label: 'diff.openFileInSidebar', run: () => { openFile(`${root}/${file.path}`) } })
        }
      } else {
        const url = owner.fileUrls[file.path]
        if (url !== undefined) list.push({ label: 'diff.openFileInBrowser', run: () => { openLink(url) } })
      }
    }
    // The header's writes again, for a narrow pane on a device without hover, where the header hides them.
    if (writeSide === 'unstaged') {
      list.push({ label: 'diff.stageFile', separated: true, disabled: writes.writing, run: () => { writes.write('stage', [file]) } })
      if (restorable(file)) list.push({ label: 'diff.restoreFileMenu', disabled: writes.writing, run: () => { writes.write('restore', [file]) } })
    } else if (writeSide === 'staged') {
      list.push({ label: 'diff.unstageFile', separated: true, disabled: writes.writing, run: () => { writes.write('unstage', [file]) } })
    }
    return list
  }

  // A review addresses the head commit whatever commits the view shows: the head the whole diff was read at, or the head
  // of the latest status beside chosen commits. A pending review on the code host is submitted or discarded there;
  // without one, the summary and any comment drafts kept in the browser are published as one review.
  let reviewHead: string | null = null
  if (data?.kind === 'change') reviewHead = data.commits === null ? data.headSha : prHead
  const pendingReview = review?.pendingReview ?? null
  const finishWrite = async (send: () => Promise<string | undefined>, done: ForgePanelKey): Promise<void> => {
    if (reviewRunning.current) return
    reviewRunning.current = true
    setReviewBusy(true)
    setReviewError(null)
    try {
      const failure = await send()
      if (failure !== undefined) {
        setReviewError(failure)
        return
      }
      report(done, { tone: 'success' })
      setReviewOpen(false)
    } finally {
      reviewRunning.current = false
      setReviewBusy(false)
    }
  }
  // The change request a review addresses, at `reviewHead`; local changes offer no review form.
  const reviewData = data !== null && data.kind === 'change' ? data : null
  const closeReview = useCallback((): void => { setReviewOpen(false) }, [])
  const checkReview = useCallback((): void => {
    /* v8 ignore next -- the check control renders only with a change request */
    if (reviewData !== null) openLink(reviewData.url)
  }, [openLink, reviewData])
  const reconcileReview = useCallback((): void => {
    queue.finish(false)
    setReviewError(null)
  }, [queue])
  const discardReview = useCallback((): void => {
    /* v8 ignore next -- the discard control renders only with a change request, the head a review addresses, and a pending review */
    if (reviewData === null || reviewHead === null || pendingReview === null) return
    void finishWrite(() => writeReview(reviewData.url, { kind: 'discard-pending', headSha: reviewHead, review: pendingReview.id }), 'review.discarded')
  }, [finishWrite, pendingReview, reviewData, reviewHead, writeReview])
  const submitReviewForm = useCallback((): void => {
    /* v8 ignore next -- the review form renders only with a change request and the head a review addresses */
    if (reviewData === null || reviewHead === null) return
    const latest = queue.getSnapshot()
    if (pendingReview === null) {
      void publishReview(reviewData.url, { kind: 'review', headSha: reviewHead, event: latest.event,
        body: latest.body, comments: latest.comments.map(item => item.comment) }, url => queue.finish(true, url))
      return
    }
    // The submission is kept as the write to reconcile until the host answers, so an unknown outcome blocks another
    // submission, which would otherwise publish a second review once the pending review no longer reads.
    void finishWrite(async () => {
      if (!queue.begin({ kind: 'review', headSha: reviewHead, event: latest.event, body: latest.body, comments: [] })) {
        return t('review.saveFailed')
      }
      const refusal = await sendWrite(reviewData.url, { kind: 'submit-pending', headSha: reviewHead, review: pendingReview.id,
        event: latest.event, body: latest.body })
      if (refusal === undefined) {
        if (!queue.finish(true)) report('review.saveFailed')
        return undefined
      }
      if (!refusal.unknown) queue.finish(false)
      return refusal.message
    }, 'review.submitted')
  }, [finishWrite, pendingReview, publishReview, queue, report, reviewData, reviewHead, sendWrite, t])
  const reviewForm = tab.visible && reviewData !== null && reviewOpen && reviewHead !== null && <SubmitReview queue={queue}
    url={reviewData.url} headSha={reviewHead} pending={pendingReview} events={review?.reviewEvents ?? null} busy={reviewBusy}
    error={reviewError}
    close={closeReview}
    check={checkReview} reconcile={reconcileReview}
    submit={submitReviewForm}
    discard={pendingReview === null ? undefined : discardReview} t={t} />

  /** Add a comment to the pending review on the code host at the head the comment was selected on. */
  const addPending = (selection: ReviewSelection): Promise<string | undefined> => {
    if (selection.source.kind !== 'change') return Promise.resolve(t('review.stale'))
    const { path, side, startLine, endLine, body } = selection.comment
    return writeReview(selection.source.url, { kind: 'add-pending', headSha: selection.source.headSha, comment: { path, side, startLine, endLine, body } })
  }

  /** Report a reference or receipt removed from the view and offer to put it back where it was. */
  const reportRemoved = (removed: RemovedRecord): void => {
    report('review.recordRemoved', { tone: 'success', undo: () => { if (!queue.restoreRecord(removed)) report('toast.undoFailed') } })
  }
  const recordActions: ReviewActions = {
    source: shownSource ?? (source.kind === 'local'
      ? reviewSourceOf({ kind: 'local', files: [], scope: localScope, head: localHead, worktree: localHead?.worktree ?? null, base: null, omitted: 0 })
      : { kind: 'change', url: source.url, headSha: '', commits: rangeOf(changeCommits) }),
    records: queue, addToInput: addReviewToInput, openLink, quoteCopy, onRemoved: reportRemoved,
  }
  const absentPaths = [...new Set([...reviewState.comments, ...reviewState.records.map(item => item.selection)]
    .filter(item => sameReviewSource(item.source, recordActions.source)).map(item => item.comment.path))]
    .filter(path => !data?.files.some(file => file.path === path))
  const orphanRecords = absentPaths.map(path => <OrphanReviews key={path} path={path} actions={recordActions} t={t} />)

  // Thread groups keep their identity across renders that change neither the threads nor what their cards share, so
  // only the sections whose threads changed redraw.
  const url = data?.kind === 'change' ? data.url : null
  const family = entry?.forge?.forge ?? null
  const threadActions = useMemo((): ThreadActions | null => review === null || url === null ? null : {
    author: prAuthor,
    addToInput: (thread, range) => addThreadToInput(thread, url, range),
    quoteCopy,
    openLink,
    forge: family,
    readText: (commit, path) => changeRequestText(url, commit, path),
    inputFailed: () => { live.current.report(quoteCopy?.failed ?? 'thread.inputFailed') },
    focused: focus,
    writes: {
      write: (write: ThreadWrite) => live.current.writeReview(url, { ...write, headSha: review.headSha }),
      reviewStarted: review.pendingReview !== null,
      canReview: review.viewerCanReview,
    },
  }, [review, url, prAuthor, addThreadToInput, quoteCopy, openLink, family, changeRequestText, focus])
  const fileThreads = useMemo(() => new Map<string, FileThreads>(threadActions === null ? []
    : [...placed.files].map(([path, group]) => [path, { ...group, actions: threadActions }])), [placed.files, threadActions])
  /** Show a file's next unresolved thread in display order after the one last shown, or its first. */
  const nextThread = (path: string): void => {
    const order = inFileOrder(placed.entries.filter(({ thread }) => thread.path === path && !thread.resolved),
      allFiles.find(file => file.path === path))
    const next = order[(order.findIndex(({ thread }) => thread.id === focus?.id) + 1) % order.length]
    /* v8 ignore next -- the count that calls this shows only while the file has an unresolved thread. */
    if (next !== undefined) openThread(next, false)
  }
  /** Close the thread list at the reader's request and return the focus to its toggle. */
  const closeThreadList = useCallback((): void => {
    setThreadList(value => ({ ...value, open: false }))
    threadsToggle.current?.focus()
  }, [])
  /**
   * Show a thread in its file, unfolded and centered; `focusCard` moves the focus to it. With `written`, an outdated
   * thread shows in the changes up to the commit it was written on, where its lines still are, while the status names
   * the base commit those changes start from; without that commit, and when it is lost, it stays in its file's outdated
   * section. Chosen commits that do not show the thread give way to all commits, whose diff holds the file of every
   * thread with a position at the head: commits that do not hold its lines, and commits whose changes lack its file or
   * are still being read, when the thread list shows the places of the changes read before. A thread on a file that
   * all commits lack opens on the host, at once when they are loaded and else once they are.
   */
  const openThread = ({ thread, place }: PlacedThread, focusCard: boolean, written = false): void => {
    const original = written && place.kind === 'outdated' && !place.lost && entry?.snapshot?.baseSha !== undefined ? thread.original : null
    // No file is held while other changes are read.
    const held = allFiles.some(file => file.path === thread.path)
    const url = thread.comments[0]?.url ?? null
    if (original !== null) actions.committed(tab.id, { upTo: original.commit })
    else if (place.kind === 'elsewhere' || (!held && changeCommits !== null)) actions.committed(tab.id, null)
    else if (!held && data !== null) {
      if (url !== null) openLink(url)
      return
    }
    setFocus(value => ({ id: thread.id, revision: (value?.revision ?? 0) + 1 }))
    setRevealed(value => new Set([...value, thread.path]))
    jump(thread.path, { id: thread.id, focus: focusCard, url })
  }
  const jump = (path: string, center: Wanted['center'] = null): void => {
    setTreeState(value => ({ ...value, selected: path }))
    setChosen(value => ({ ...value, [path]: true }))
    setWanted({ path, center })
  }
  /**
   * The file being read: the file last jumped to while the scroll stays there, else the first file whose section still
   * reaches below the viewport top, so the gap between two cards at the top belongs to the file after it; past the last
   * section, the last file.
   */
  const currentIndex = (viewport: HTMLElement): number => {
    const remembered = jumpPosition.current
    const index = remembered !== null && remembered.data === data && remembered.top === viewport.scrollTop
      ? files.findIndex(file => file.path === treeState.selected) : -1
    if (index >= 0) return index
    const top = viewport.getBoundingClientRect().top
    const reading = files.findIndex((file) => {
      const section = sections.current.get(file.path)
      return section !== undefined && section.getBoundingClientRect().bottom > top + 1
    })
    return reading >= 0 ? reading : Math.max(0, files.length - 1)
  }
  /** Whether a key press belongs to a field, a comment, a menu, or a text selection rather than to the file list. */
  const typing = (container: HTMLElement, origin: EventTarget): boolean => {
    const selection = window.getSelection()
    // A target other than an element has no `closest`, so it counts as typing.
    return !container.contains(origin as Node)
      || (origin as Partial<Element>).closest?.('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [data-forge-comment], [role="menu"]') !== null
      || (selection !== null && !selection.isCollapsed)
  }
  const navigateFiles = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (!tab.visible || event.defaultPrevented || event.nativeEvent.isComposing
      || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey
      || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return
    const viewport = event.currentTarget
    if (typing(viewport, event.target)) return
    const index = currentIndex(viewport)
    event.preventDefault()
    event.stopPropagation()
    const next = files[index + (event.key === 'ArrowRight' ? 1 : -1)]
    if (next === undefined) return
    viewport.focus({ preventScroll: true })
    jump(next.path)
  }
  /** Mark a file viewed and collapse it, keeping its header in view, or clear its mark and expand it. */
  const markViewed = (owner: ChangesData, file: ForgeDiffFile, viewed: boolean): void => {
    if (host !== null) {
      if (!host.mark(file.path, viewed)) return
    } else if (!viewedFiles.mark(viewedKey, owner.files, file.path, viewed)) {
      report('viewed.saveFailed')
      return
    }
    const section = sections.current.get(file.path)
    const viewport = scrollport.current
    if (viewed && section !== undefined && viewport !== null
      && section.getBoundingClientRect().top < viewport.getBoundingClientRect().top) setWanted({ path: file.path, center: null })
    // A new mark collapses the file through its default; clearing a mark expands it.
    setChosen(({ [file.path]: _choice, ...value }) => viewed ? value : { ...value, [file.path]: true })
  }
  /** The shown file whose section holds an element or a text node, if any. */
  const fileAt = (target: EventTarget | null | undefined): ForgeDiffFile | undefined => {
    // A text node has no `closest`, so its parent element answers.
    const node = target as Partial<Element> | null | undefined
    const section = node?.closest?.('[data-forge-diff-file]') ?? node?.parentElement?.closest('[data-forge-diff-file]')
    const path = section?.getAttribute('data-forge-diff-file')
    return files.find(file => file.path === path)
  }
  // `V` marks or clears the file being read, from anywhere in the tab except fields, comments, and menus: the file
  // holding the focus, else the one holding the text cursor, as after clicking its code, else the file at the top.
  const toggleViewed = (event: KeyboardEvent<HTMLDivElement>): void => {
    const viewport = scrollport.current
    if (!tab.visible || event.defaultPrevented || event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey
      || event.key.toLowerCase() !== 'v' || viewport === null || data === null || typing(event.currentTarget, event.target)) return
    const file = fileAt(event.target) ?? fileAt(window.getSelection()?.anchorNode) ?? files[currentIndex(viewport)]
    /* v8 ignore next -- the files region renders only while files show, so its position always names one */
    if (file === undefined) return
    event.preventDefault()
    markViewed(data, file, viewedStateOf(marks, file.path, file.digest) !== 'viewed')
  }

  // What the section handlers and comment actions read when they run, replaced on every render. The assignment happens
  // during render rather than in an effect because the file menus read their actions while this same render draws them;
  // an effect would hand them the previous diff's links. A render React discards leaves values derived from the same
  // props and state, which the retried render assigns again.
  const callbacks = {
    data, expandedByDefault, expand, readContext, markViewed, fileActions, publishReview, writeReview, addPending, report, nextThread,
    lensTitle, renderSlot, kept, reportRemoved, t, write: writes.write,
  }
  const live = useRef(callbacks)
  live.current = callbacks
  const handlers = useMemo((): DiffFileHandlers => ({
    toggle: (file) => {
      const byDefault = live.current.expandedByDefault(file)
      setChosen(value => ({ ...value, [file.path]: !(value[file.path] ?? byDefault) }))
    },
    reveal: (path) => { setRevealed(value => new Set([...value, path])) },
    expand: (file, index, expansion) => {
      const { data: owner, expand: open } = live.current
      /* v8 ignore next -- sections render only while changes are loaded */
      if (owner !== null) open(owner, file, index, expansion)
    },
    readContext: (file) => {
      const { data: owner, readContext: read } = live.current
      /* v8 ignore next -- sections render only while changes are loaded */
      if (owner !== null) read(owner, file)
    },
    view: (file, viewed) => {
      const { data: owner, markViewed: mark } = live.current
      /* v8 ignore next -- sections render only while changes are loaded */
      if (owner !== null) mark(owner, file, viewed)
    },
    write: (file, kind) => { live.current.write(kind, [file]) },
    actions: (file) => {
      const { data: owner, fileActions: list } = live.current
      /* v8 ignore next -- sections render only while changes are loaded */
      return owner === null ? [] : list(owner, file)
    },
    section: (path, element) => {
      if (element === null) sections.current.delete(path)
      else sections.current.set(path, element)
    },
    nextThread: (path) => { live.current.nextThread(path) },
    reach,
    annotation: (path, item: SourcedAnnotation) => target === null ? null : live.current.renderSlot('forge.diff.line.annotation',
      { target, path, annotation: item.annotation }, { entryKey: item.source }),
    fileMenu: (file, dismiss) => target === null ? null : live.current.renderSlot('forge.changes.file.menu', { target, file, dismiss }),
    unfold: (path) => {
      const { kept: current } = live.current
      setUnfolded(value => ({ kept: current, paths: new Set([...(value.kept === current ? value.paths : []), path]) }))
    },
  }), [reach, target])
  const reviewStarted = pendingReview !== null
  const publishingBlocked = reviewState.uncertain !== null
  // Comments on a commit range or on local changes go to the input only; a whole change request also takes comments on the
  // code host: into its pending review once the threads say the user may review, and on their own while the user has no
  // pending review, since GitHub refuses a single comment beside one and the view keeps one rule for every host.
  const whole = data?.kind === 'change' && data.commits === null
  const queueable = whole && review?.viewerCanReview === true
  const single = whole && pendingReview === null
  const fileReview = useMemo((): ReviewActions | undefined => shownSource === null ? undefined : {
    source: shownSource,
    addToInput: addReviewToInput,
    quoteCopy,
    renderActions: owner => target === null ? null : live.current.renderSlot('forge.diff.comment.actions', { target, ...owner }),
    records: queue, openLink, reviewStarted,
    onQuoted: (selection) => { if (!queue.recordAgent(selection)) live.current.report('review.saveFailed') },
    onRemoved: (removed) => { live.current.reportRemoved(removed) },
    publishingBlocked,
    ...queueable ? { queue: (selection: ReviewSelection) => live.current.addPending(selection) } : {},
    ...single ? {
      publish: (selection: ReviewSelection) => selection.source.kind === 'change'
        ? live.current.publishReview(selection.source.url, { kind: 'comment', headSha: selection.source.headSha, comment: selection.comment },
          url => queue.published(selection, url))
        : Promise.resolve(live.current.t('review.stale')),
    } : {},
  }, [shownSource, addReviewToInput, quoteCopy, queue, openLink, reviewStarted, publishingBlocked, queueable, single, target])

  let body: ReactNode
  if (data === null) {
    if (state === null && snapshot?.disconnected) {
      body = (
        <div className={css.centered}>
          <span>{t('stream.failed')}</span>
          <Button size="sm" variant="outline" onClick={reconnect}>{t('retry')}</Button>
        </div>
      )
    } else if (failed === null) {
      body = <div className={css.files} aria-busy="true"><ChangesLoading split={split} t={t} /></div>
    } else {
      body = (
        <div className={css.centered} role="status">
          <span>{failureText}</span>
          {(retry || changeUrl !== null || automaticBase !== false) && (
            <div className={css.actions}>
              {retry && <Button size="sm" variant="outline" onClick={refresh}>{t('retry')}</Button>}
              {automaticBase}
              {changeUrl !== null && (
                <Button size="sm" variant="outline" onClick={openChangeInBrowser}>{t('diff.viewInBrowser')}</Button>
              )}
            </div>
          )}
        </div>
      )
    }
  } else if (data.files.length === 0) {
    body = <div className={css.files}>{orphanRecords}<div className={css.centered}>{t('diff.empty')}</div></div>
  } else if (files.length === 0) {
    body = <div className={css.files}>{orphanRecords}<div className={css.centered}>{t('lens.empty')}</div></div>
  } else {
    body = (
      <div ref={attachScrollport} className={css.files} style={countColumn} data-forge-changes-scroll="" role="region"
        aria-label={t('diff.allFiles', { count: files.length })} aria-keyshortcuts="ArrowLeft ArrowRight V" tabIndex={0}
        onKeyDown={navigateFiles} onScroll={(event) => {
          if (jumpPosition.current?.top !== event.currentTarget.scrollTop) jumpPosition.current = null
        }}>
        {files.map((file) => {
          const path = file.path
          const badge = badgeOf(file, data, t)
          return (
            <DiffFile
              key={path}
              visible={tab.visible}
              file={file}
              review={fileReview}
              expanded={isExpanded(file)}
              large={drawnLines(file) > LARGE_FILE_LINES}
              revealed={revealed.has(path)}
              text={current.texts[path]}
              open={current.open[path] ?? NO_GAPS}
              split={split}
              wrap={wrap}
              badge={badge.text}
              badgeLetter={badge.letter}
              tooltip={pathTooltipOf(file, t)}
              threads={fileThreads.get(path)}
              annotations={annotations.get(path)}
              annotationLimit={annotationLimit}
              folded={folds.get(path)}
              drawNow={wanted !== null && wanted.center !== null && wanted.path === path}
              viewed={viewedStateOf(marks, path, file.digest)}
              viewedNote={host === null ? t('viewed.hint') : host.unavailable ? t('viewed.unavailable')
                : host.saving(path) ? t('viewed.saving') : t('viewed.hintHost')}
              viewedDisabled={host !== null && (host.unavailable || host.saving(path))}
              writes={writeSide}
              writing={writes.writing}
              handlers={handlers}
              t={t}
            />
          )
        })}
        {orphanRecords}
      </div>
    )
  }
  const navigator: ChangedFilesProps = {
    files, state: treeState, t, viewed: viewedPaths,
    filter: (query) => { setTreeState(value => ({ ...value, query })) },
    toggle: (path) => { setTreeState(value => ({ ...value, collapsed: { ...value.collapsed, [path]: value.collapsed[path] !== true } })) },
    jump,
    ...review === null ? {} : { threadCounts: placed.unresolved },
  }
  // The toolbar collapses every file while any is expanded, as the files on screen show, and expands every file otherwise.
  const anyExpanded = files.some(isExpanded)
  const expansionLabel = t(anyExpanded ? 'diff.collapseAll' : 'diff.expandAll')
  const toggleExpansion = (): void => { setChosen(Object.fromEntries(files.map(file => [file.path, !anyExpanded]))) }
  const toggleSplit = (): void => { actions.toggledSplit(tab.id) }
  const toggleWrap = (): void => { actions.toggledWrap(tab.id) }
  const toggleTests = useCallback((): void => { actions.toggledTests(tab.id) }, [actions, tab.id])
  const chooseScope = useCallback((next: ForgeLocalScope['kind']): void => { actions.scoped(tab.id, next) }, [actions, tab.id])
  const dropUncertainReview = useCallback((): void => {
    queue.finish(false)
    setReviewError(null)
  }, [queue])
  const retryLens = useCallback((): void => { setLensAttempt(value => value + 1) }, [])
  const clearLens = useCallback((): void => { chooseLens(null) }, [chooseLens])
  const chooseThreadFilter = useCallback((filter: ThreadFilter): void => {
    setThreadList(value => ({ ...value, filter }))
  }, [])
  const claimThreadList = useCallback((): void => { setThreadList(value => ({ ...value, claim: false })) }, [])
  const openListedThread = useCallback((entry: PlacedThread, covering: boolean): void => {
    // A list that covers the files closes and hands the focus to the thread it opens, which it would cover.
    if (covering) setThreadList(value => ({ ...value, open: false }))
    openThread(entry, covering, true)
  }, [openThread])
  const chooseCommit = useCallback((next: ForgeCommitRange | null): void => { actions.committed(tab.id, next) }, [actions, tab.id])
  const chooseLocalHead = useCallback((next: ChangesHead | null): void => { actions.headed(tab.id, next) }, [actions, tab.id])
  const chooseBase = useCallback((next: ForgeBaseBranch | null): void => { actions.based(tab.id, next) }, [actions, tab.id])
  const openReview = useCallback((): void => { setReviewOpen(true) }, [])
  const treeAction = t(treePosition === 'left' ? 'diff.moveFileTreeRight' : treePosition === 'right' ? 'diff.hideFileTree' : 'diff.showFileTreeLeft')
  let additions = 0
  let deletions = 0
  for (const file of files) {
    additions += file.additions
    deletions += file.deletions
  }
  const viewedCount = files.filter(file => viewedStateOf(marks, file.path, file.digest) === 'viewed').length
  const treeShown = allFiles.length > 0 && treePosition !== 'hidden'
  const lensProps = { lens, counts: lensCounts, hideTests, choose: (next: ChangesLens) => { actions.lensed(tab.id, next) }, t }
  const localSource = source.kind === 'local'
  const commitList = localSource ? listLocalCommits : listChangeCommits
  const commitKept = localSource ? 'newest' : 'oldest'
  const commitMenu = localSource && scope !== 'branch' ? null : (
    // The narrowest header leaves out a picker that shows every commit; chosen commits stay, to say what the files are of.
    <span className={clsx(css.commitSlot, chosenCommits === null && css.foldCommits)}>
      <CommitMenu chosen={chosenCommits} visible={tab.visible}
        list={commitList} kept={commitKept} version={commitsVersion}
        choose={chooseCommit} t={t} />
    </span>
  )
  const baseLabel = data?.kind === 'local' ? data.base : null
  const bulk = writeSide === undefined ? null : {
    label: t(writeSide === 'unstaged' ? 'diff.stageAll' : 'diff.unstageAll'),
    disabled: writes.writing || files.length === 0,
    run: () => { writes.write(writeSide === 'unstaged' ? 'stage' : 'unstage', files) },
  }
  const toolbarStyle: CSSProperties & { '--forge-tree-width': string } = { '--forge-tree-width': `${treeWidth}px` }
  return (
    <div className={css.root} data-forge-changes={source.kind} onKeyDown={toggleViewed}>
      {source.kind === 'local'
        ? <LocalHeader state={state} scope={scope} head={localHead} headMissing={headMissing} base={base}
          baseLabel={baseLabel} missing={failed === 'forgePanel/base-missing'} visible={tab.visible}
          diffBases={diffBases} chooseHead={chooseLocalHead}
          choose={chooseBase} commitMenu={commitMenu}
          bulk={bulk}
          createChangeRequest={createChangeRequest} t={t} />
        : <ChangeHeader url={source.url} entry={entry} status={status} openLink={openLink} commitMenu={commitMenu}
          reviewCount={(pendingReview?.comments ?? 0) + reviewState.comments.length}
          reviewDisabled={reviewHead === null} onReview={openReview} t={t} />}
      {!reviewOpen && reviewState.error !== null && <Notice>{t(reviewState.error === 'load' ? 'review.loadFailed' : 'review.saveFailed')}</Notice>}
      {!reviewOpen && reviewState.uncertain !== null && !reviewBusy && source.kind === 'change' && <div className={css.reviewNotice} role="alert">
        <span>{t('review.unknown')}</span>
        {reviewState.uncertain.kind === 'comment' && <blockquote>{reviewState.uncertain.comment.body}</blockquote>}
        <Button size="sm" variant="outline" onClick={recheckReview}>{t('review.recheck')}</Button>
        <Button size="sm" variant="outline" onClick={dropUncertainReview}>{t('review.confirmRetry')}</Button>
      </div>}
      {!reviewOpen && reviewError !== null && reviewState.uncertain === null && <Notice>{reviewError}</Notice>}
      <div className={css.toolbar} data-tree={treeShown ? treePosition : 'hidden'} style={toolbarStyle}>
        {/* Above the file tree, the lens spans the tree's width; elsewhere a menu in the toolbar takes its place. */}
        {treeShown && <div className={css.lensCell}><LensControl {...lensProps} need={setLensWidth} /></div>}
        <div ref={toolbarRow} className={css.toolbarMain}>
          {/* A branch that no worktree has checked out has neither a working tree nor an index, so it has the `branch` scope alone. */}
          {tab.visible && source.kind === 'local' && (localHead === null || localHead.worktree !== null)
            && <ScopeMenu scope={scope} choose={chooseScope} t={t} />}
          {tab.visible && (
            <span className={css.filesSlot}><ChangedFilesMenu {...navigator} loading={data === null && failed === null} visible /></span>
          )}
          {tab.visible && allFiles.length > 0 && (
            <span className={css.lensMenu}><LensMenu {...lensProps} visible /></span>
          )}
          {allFiles.length > 0 && <span className={css.foldTests}>
            <HideTestsSwitch hidden={hideTests} toggle={toggleTests} t={t} />
          </span>}
          {tab.visible && allFiles.length > 0 && lensChoices.length > 0 && (
            // A chosen lens stays in the row, where it says what the files are filtered by.
            <span className={activeLens === null ? css.foldTests : css.lensSlot}>
              <LensFilterMenu lenses={lensChoices} chosen={chosenChoice} run={lensRun.run} choose={chooseLens} visible t={t} />
            </span>
          )}
          <span className={css.spacer} data-fold-spacer="" />
          <span className={css.foldPlugins}>{target !== null && renderSlot('forge.changes.toolbar', { target, form: 'bar', close: noop })}</span>
          {/* A truncated read keeps the list, whose footer says so, even when it kept no thread. */}
          {review !== null && (review.threads.length > 0 || review.truncated) && (
            <button ref={threadsToggle} type="button" className={css.threadsToggle} aria-pressed={threadList.open} data-forge-threads-toggle=""
              aria-label={t('thread.listAria', { count: review.threads.length })}
              onClick={() => { setThreadList(value => ({ ...value, open: !value.open, claim: !value.open })) }}>
              {t('thread.list')}<span className={css.threadsTotal}>{review.threads.length}</span>
            </button>
          )}
          <span className={css.progressSlot}><ViewedProgress viewed={viewedCount} total={files.length} t={t} /></span>
          {files.length > 0 && (
            <span className={clsx(css.totals, css.foldViews)}><Counts file={{ additions, deletions, binary: false }} t={t} /></span>
          )}
          <span className={css.tools}>
            {toolbarRefresh && (
              <Tooltip label={t('diff.refresh')} side="bottom" delayMs={500}>
                <button type="button" className={clsx(css.tool, css.foldRefresh)} aria-label={t('diff.refresh')} onClick={refresh}>
                  <RefreshGlyph busy={rereading} size={16} />
                </button>
              </Tooltip>
            )}
            <Tooltip label={expansionLabel} side="bottom" delayMs={500}>
              <button type="button" className={clsx(css.tool, css.foldViews)} data-expanded={anyExpanded ? '' : undefined} aria-label={expansionLabel}
                disabled={files.length === 0} onClick={toggleExpansion}>
                <IconChevronsUpDownOutlineRegular />
              </button>
            </Tooltip>
            <Tooltip label={t(split ? 'diff.unified' : 'diff.split')} side="bottom" delayMs={500}>
              <button type="button" className={clsx(css.tool, css.foldViews)} aria-pressed={split} aria-label={t('diff.splitAria')}
                onClick={toggleSplit}>
                <IconCompareSplitOutlineRegular className={css.compareIcon} />
              </button>
            </Tooltip>
            <Tooltip label={t(wrap ? 'diff.nowrap' : 'diff.wrap')} side="bottom" delayMs={500}>
              <button type="button" className={clsx(css.tool, css.foldViews)} aria-pressed={wrap} aria-label={t('diff.wrapAria')}
                onClick={toggleWrap}>
                {wrap ? <IconNowrapFillRegular /> : <IconWrapFillRegular />}
              </button>
            </Tooltip>
            <span className={css.treeToggle}>
              <Tooltip label={treeAction} side="bottom" delayMs={500}>
                <button type="button" className={css.tool} aria-label={treeAction} aria-expanded={treePosition !== 'hidden'}
                  aria-controls={treeId} disabled={allFiles.length === 0}
                  onClick={() => { setTreePosition(value => value === 'left' ? 'right' : value === 'right' ? 'hidden' : 'left') }}>
                  <IconWorkspaceTreeOutlineRegular />
                </button>
              </Tooltip>
            </span>
            <ViewOptionsMenu visible={tab.visible} options={{
              anyExpanded, hasFiles: files.length > 0, toggleExpansion, split, toggleSplit, wrap, toggleWrap,
              hideTests: allFiles.length > 0 ? hideTests : undefined, toggleTests, refresh: toolbarRefresh ? refresh : undefined,
              lenses: allFiles.length > 0 && activeLens === null ? lensChoices : [], chooseLens,
              plugins: close => target === null ? null : renderSlot('forge.changes.toolbar', { target, form: 'menu', close }),
            }} t={t} />
          </span>
        </div>
      </div>
      {data !== null && failed !== null && (
        <Notice action={retry
          ? <Button size="sm" variant="outline" className={css.noticeAction} onClick={refresh}>{t('retry')}</Button>
          : automaticBase !== false && <span className={css.noticeAction}>{automaticBase}</span>}>
          {failureText}
        </Notice>
      )}
      {data?.kind === 'change' && data.localAhead !== null && data.localAhead > 0 && (
        <Notice>{t('diff.stale', { count: data.localAhead })}</Notice>
      )}
      {data?.kind === 'local' && data.omitted > 0 && <Notice>{t('diff.omitted', { count: data.omitted })}</Notice>}
      {lensRun.run.kind === 'failed' && chosenChoice !== null && (
        <Notice action={<span className={css.noticeAction}>
          {lensRun.run.code === 'forgePanel/lens-stale'
            ? <Button size="sm" variant="outline" onClick={refresh}>{t('diff.refresh')}</Button>
            : <Button size="sm" variant="outline" onClick={retryLens}>{t('retry')}</Button>}
          <Button size="sm" variant="outline" onClick={clearLens}>{t('filterLens.clear')}</Button>
        </span>}>
          {lensRun.run.code === 'forgePanel/lens-stale' ? t('filterLens.stale', { lens: chosenChoice.title })
            : lensRun.run.code === 'forgePanel/lens-interrupted' ? t('filterLens.interrupted', { lens: chosenChoice.title })
              : t('filterLens.failed', { lens: chosenChoice.title, message: lensRun.run.message })}
        </Notice>
      )}
      {data?.kind === 'change' && data.viewed?.kind === 'failed' && (
        <Notice action={<Button size="sm" variant="outline" className={css.noticeAction} onClick={refresh}>{t('retry')}</Button>}>
          {t('viewed.readFailed', { message: data.viewed.message })}
        </Notice>
      )}
      {data?.kind === 'change' && threadRead.failure !== null && (
        <Notice action={<Button size="sm" variant="outline" className={css.noticeAction} onClick={refresh}>{t('retry')}</Button>}>
          {t('thread.loadFailed', { message: threadRead.failure })}
        </Notice>
      )}
      {reviewForm}
      <div className={css.body}>
        {body}
        {allFiles.length > 0 && (
          <FileTreePane {...navigator} id={treeId} position={treePosition} least={lensWidth} onWidth={setTreeWidth} />
        )}
        {review !== null && threadsOn?.kind === 'change' && threadList.open && (
          <ThreadList entries={placed.entries} files={threadFiles} truncated={review.truncated} url={threadsOn.url}
            filter={threadList.filter} choose={chooseThreadFilter}
            claim={threadList.claim} claimed={claimThreadList}
            open={openListedThread}
            openLink={openLink} forge={family} close={closeThreadList} t={t} />
        )}
      </div>
      {writes.restoring !== null && (
        <Modal open tone="warning" title={t('diff.restore.title')} closeLabel={t('review.close')} onClose={writes.restoring.cancel}
          footer={(
            <>
              <Button variant="outline" data-modal-autofocus onClick={writes.restoring.cancel}>{t('review.cancel')}</Button>
              <Button variant="primary" onClick={writes.restoring.confirm}>{t('diff.restore.confirm')}</Button>
            </>
          )}>
          <p className={css.restoreText}>{t(restoreCopyOf(writes.restoring.file), { path: writes.restoring.file.path })}</p>
        </Modal>
      )}
    </div>
  )
}
