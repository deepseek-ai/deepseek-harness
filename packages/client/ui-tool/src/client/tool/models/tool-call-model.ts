/**
 * Pure row-model derivation for tool summary rows: variant classification,
 * one-line summary, expansion-time body input, and flattened result output
 * from the frozen call slice. Labels keep the call arguments; navigation,
 * output, and errors use the settled result. A supported terminal
 * call gets its expanded body from `terminalCardModel` instead.
 */
import type { ToolArgs, ToolCallBlock, ToolResultNode } from '@deepseek-ai/dsh-client-ui-chat/client'
import type { LocaleKeysOf, TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import { parsePatch, PatchParseError, type PatchOperation } from '@deepseek-ai/dsh-fs-patch'
import { abbreviateHomePath, isAbsoluteWorkspacePath, relativizeToCwd } from '@deepseek-ai/dsh-util-workspace-path'
import { recordedAbsolutePath } from './recorded-path.ts'

export type { ToolCallBlock } from '@deepseek-ai/dsh-client-ui-chat/client'

/** Tool-call row variants selected by the generic atomic renderer. */
export type ToolRowVariant = 'search' | 'read' | 'bash' | 'write' | 'edit' | 'code' | 'others'

/** Row lifecycle state used by summary styling and accessible status text. */
export type ToolRowState = 'preparing' | 'running' | 'ok' | 'error' | 'stopped'

/**
 * Why Auto mode kept a call from running: the reviewer rejected it
 * (`denied`), rejected a sibling call of the same response (`stopped`), the
 * user rejected it after the review could not run (`user-rejected`), or the
 * review could not run while nobody could be asked (`failed`).
 */
export type AutoReviewBlockKind = 'denied' | 'stopped' | 'user-rejected' | 'failed'

/** Locale-neutral structured fact consumed only by the user-facing Tool row. */
export interface AutoReviewDenial {
  kind: AutoReviewBlockKind
  /**
   * Raw persisted reason: the call's rationale (`denied`), the rejected
   * siblings' rationales (`stopped`), or the English failure cause; display
   * normalization happens at render time.
   */
  reason: string | null
}

/** Persisted Auto mode result identity (`name`, `code`) per block kind. */
const AUTO_REVIEW_BLOCKS: Record<AutoReviewBlockKind, { readonly name: string; readonly code: string }> = {
  denied: { name: 'AutoReviewDeniedError', code: 'AUTO_REVIEW_DENIED' },
  stopped: { name: 'AutoReviewStoppedError', code: 'AUTO_REVIEW_STOPPED' },
  'user-rejected': { name: 'AutoReviewUserRejectedError', code: 'AUTO_REVIEW_USER_REJECTED' },
  failed: { name: 'AutoReviewFailedError', code: 'AUTO_REVIEW_FAILED' },
}

type ToolTitleKey = Extract<LocaleKeysOf<'conversation'>, `tool.title.${string}` | 'ask.rowTitle' | 'todo.rowTitle'>

/** Locale key per generic row variant. */
export const VARIANT_TITLE_KEYS = {
  search: 'tool.title.search', read: 'tool.title.read', bash: 'tool.title.bash',
  write: 'tool.title.write', edit: 'tool.title.edit', code: 'tool.title.code',
  others: 'tool.title.generic',
} as const satisfies Record<ToolRowVariant, ToolTitleKey>

/**
 * Known tool name -> variant.
 *
 * `cordis_define` is deliberately absent: ui-cordis registers a keyed
 * `tool.call.toolview` entry for it, and a keyed hit REPLACES the generic row
 * (this table is only reached through GenericToolCard, the dispatch fallback in
 * ToolCallTree). An entry here would be unreachable, and a second title for the
 * same call would be a second answer to a question the card already owns.
 */
const TOOL_VARIANTS: Record<string, ToolRowVariant> = {
  bash: 'bash',
  // The PowerShell twin is a shell tool: the bash row family (icon, colors)
  // with its own title from TOOL_TITLE_KEYS, not the generic `others` row.
  pwsh: 'bash',
  read: 'read',
  // read_image is a single-file read: the same browse icon and the same openable
  // path summary (FILE_PATH_VARIANTS covers `read`), with its own title key below.
  // Left unclassified it falls to `others`, which titles the row generically and
  // derives no filePath — so the path the row advertises as openable never is.
  read_image: 'read',
  web_fetch: 'read',
  web_search: 'search',
  grep: 'search',
  glob: 'search',
  write: 'write',
  edit: 'edit',
  apply_patch: 'edit',
  run_code: 'code',
  cua_run_code: 'code',
  cordis_package_inspect: 'read',
  cordis_runtime_inspect: 'read',
  // The three run-control verbs take one package id and produce a receipt, so
  // the generic row is the decided intent, not an unclassified default: there is
  // no program to show (that is `cordis_define`'s card) and no file to open. The
  // id lands in the summary slot, and the titles below name the act.
  cordis_run: 'others',
  cordis_stop: 'others',
  cordis_undefine: 'others',
}

/** Tool-owned titles that refine a generic row variant without replacing it. */
const TOOL_TITLE_KEYS: Record<string, ToolTitleKey> = {
  apply_patch: 'tool.title.applyPatch',
  cordis_package_inspect: 'tool.title.inspect',
  cordis_runtime_inspect: 'tool.title.inspect',
  cordis_run: 'tool.title.runCordis',
  cordis_stop: 'tool.title.stopCordis',
  cordis_undefine: 'tool.title.removeCordis',
  pwsh: 'tool.title.pwsh',
  read_image: 'tool.title.readImage',
  todo_write: 'todo.rowTitle',
  ask_user_question: 'ask.rowTitle',
  create_goal: 'tool.title.createGoal',
  get_goal: 'tool.title.getGoal',
  update_goal: 'tool.title.updateGoal',
  schedule_create: 'tool.title.createSchedule',
  schedule_list: 'tool.title.listSchedules',
  schedule_view: 'tool.title.viewSchedule',
  schedule_edit: 'tool.title.editSchedule',
  schedule_delete: 'tool.title.deleteSchedule',
  schedule_update: 'tool.title.updateSchedule',
  cordis_inspect: 'tool.title.inspect',
  cordis_inspect_list: 'tool.title.inspectProviders',
  cordis_inspect_query: 'tool.title.queryRuntime',
  cordis_inspect_self: 'tool.title.inspectPlugins',
  session_event_read: 'tool.title.readEvent',
  session_event_search: 'tool.title.searchEvents',
  session_event_trace: 'tool.title.traceEvent',
  session_search: 'tool.title.searchSessions',
  session_trace: 'tool.title.traceSession',
  list_subagent_models: 'tool.title.listModels',
  subagent: 'tool.title.subagent',
  subagent_fork: 'tool.title.subagentFork',
  list_agents: 'tool.title.listAgents',
  send_message: 'tool.title.sendMessage',
  session_send_message: 'tool.title.sendMessage',
  interrupt_agent: 'tool.title.interruptAgent',
  job_list: 'tool.title.listJobs',
  job_output: 'tool.title.readJob',
  job_kill: 'tool.title.killJob',
  terminal_open: 'tool.title.openTerminal',
  terminal_read: 'tool.title.readTerminal',
  terminal_list: 'tool.title.listTerminals',
  terminal_signal: 'tool.title.signalTerminal',
  terminal_close: 'tool.title.closeTerminal',
  lsp: 'tool.title.lsp',
  spawn_teammate: 'tool.title.spawnTeammate',
  team_task_create: 'tool.title.createTeamTask',
  team_task_get: 'tool.title.getTeamTask',
  team_task_update: 'tool.title.updateTeamTask',
  team_task_list: 'tool.title.listTeamTasks',
  wait_agent: 'tool.title.waitAgent',
}

/**
 * Classify a tool name into its row variant.
 * @param toolName - wire tool name.
 * @returns matching variant, others when unknown.
 */
export function classifyTool(toolName: string): ToolRowVariant {
  return TOOL_VARIANTS[toolName] ?? 'others'
}

/**
 * Select a tool-owned or generic title without reading arguments.
 * @param toolName - wire tool name.
 * @returns the localized title key.
 */
export function toolTitleKey(toolName: string): ToolTitleKey {
  return TOOL_TITLE_KEYS[toolName] ?? VARIANT_TITLE_KEYS[classifyTool(toolName)]
}

/** Text between two files a patch row names. */
export const FILE_TARGET_SEPARATOR = ', '

/** Text between a moved file's source and destination. */
export const FILE_TARGET_MOVE = ' → '

/** One file a patch row names, rendered as its own link when `filePath` is set. */
export interface ToolRowFileTarget {
  /** One-based patch line of the file header; identifies the file operation within its call. */
  readonly id: number
  /** Display path of a moved file's source; the source no longer exists once the move completes. */
  readonly from?: string | undefined
  /** Display path of the file, or of a move's destination. */
  readonly label: string
  /** Path to open; absent for a deletion or while the row cannot open argument paths. */
  readonly filePath: string | undefined
}

/** Everything ToolRow needs, derived once from the frozen slice. */
export interface ToolRowModel {
  variant: ToolRowVariant
  titleKey: ToolTitleKey
  /** Generic rows retain the wire tool name; available arguments append their summary. */
  summary: string
  /**
   * Operation-time absolute result path for file rows. Old results without
   * location metadata retain their argument fallback; running relative paths
   * stay unavailable until their result identifies the target.
   */
  filePath: string | undefined
  /**
   * Per-file links for a patch naming several files or a move; undefined for
   * every other row, which uses `filePath` for the whole summary.
   */
  fileTargets: readonly ToolRowFileTarget[] | undefined
  /** Original argument JSON retained for expansion-time body formatting. */
  bodyRaw: string | null
  /** Flattened result text ({@link resultText}); null while running or when the result carries no text. */
  output: string | null
  /** First line of the result text on an error row; null for every other state. */
  errorSummary: string | null
  /** Structured identity of a call Auto mode kept from running; null for every ordinary result. */
  autoReviewDenial: AutoReviewDenial | null
  state: ToolRowState
}

function deriveAutoReviewDenial(block: ToolCallBlock): AutoReviewDenial | null {
  if (!('kind' in block) || !block.isError) return null
  const error = block.error
  if (error === undefined) return null
  const kind = (Object.keys(AUTO_REVIEW_BLOCKS) as AutoReviewBlockKind[])
    .find(candidate => AUTO_REVIEW_BLOCKS[candidate].name === error.name && AUTO_REVIEW_BLOCKS[candidate].code === error.code)
  if (kind === undefined) return null
  // A durable record reaches this renderer without a type check on `reason`, so
  // a non-string value degrades to the no-reason copy exactly as a missing one.
  return { kind, reason: typeof error.reason === 'string' ? error.reason : null }
}

/**
 * Flatten a settled result's content blocks to display text: text blocks
 * verbatim, images through the supplied formatter, and other blocks
 * as pretty JSON. Empty failure content falls back to the structured error's
 * `name: code` line.
 * @param node - the settled result node.
 * @param formatImage - Optional formatter for unvalidated image attachments; omission or undefined preserves image JSON.
 * @returns the flattened result text (may be empty).
 */
export function resultText(node: ToolResultNode, formatImage?: (image: unknown) => string | undefined): string {
  const parts: string[] = []
  for (const block of node.content) {
    if (block.type === 'text') parts.push(block.text)
    else {
      const image = block.type === 'image' ? formatImage?.(block.attachment) : undefined
      parts.push(image ?? JSON.stringify(block, null, 2))
    }
  }
  if (parts.length === 0 && node.error !== undefined) {
    parts.push(`${node.error.name}: ${node.error.code}`)
  }
  return parts.reduce((text, part, index) => text + (index === 0 || text.endsWith('\n') ? '' : '\n') + part, '')
}

/**
 * Label one image attachment of a result's flattened text as its name, or its id, and size.
 * @param image - Unvalidated attachment of a recorded image block.
 * @param t - Conversation locale.
 * @returns The label; undefined for a malformed attachment, whose block {@link resultText} keeps as JSON.
 */
export function formatResultImage(image: unknown, t: TranslateNS<'conversation'>): string | undefined {
  if (typeof image !== 'object' || image === null || Array.isArray(image)) return undefined
  const { attachmentId, name, width, height, bytes } = image as Record<string, unknown>
  if (typeof attachmentId !== 'string' || attachmentId === ''
    || name !== undefined && typeof name !== 'string'
    || ![width, height, bytes].every(value => typeof value === 'number' && Number.isInteger(value) && value > 0)) return undefined
  return `${name ?? attachmentId} (${t('row.imageSize', { width, height, bytes })})`
}

function parseArgs(argsRaw: string): unknown {
  try {
    return JSON.parse(argsRaw)
  } catch {
    // Non-JSON args (mid-stream truncation or a rejected call kept verbatim): summary/body fall back to the raw string.
    return undefined
  }
}

function firstLine(text: string): string {
  const nl = text.indexOf('\n')
  return nl === -1 ? text : text.slice(0, nl)
}

function pickString(args: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const v = args[key]
    if (typeof v === 'string' && v !== '') return v
  }
  return undefined
}

/** Summary key preference per variant (args-derived; result-derived summaries are a ledger item). */
const SUMMARY_KEYS: Record<ToolRowVariant, readonly string[]> = {
  bash: ['description', 'command'],
  read: ['path', 'file_path', 'url'],
  search: ['query', 'pattern', 'url'],
  write: ['path', 'file_path'],
  edit: ['path', 'file_path'],
  code: ['description'],
  others: [],
}


/** The image a search call searches by: one on the web, named by its host, or one of the conversation. */
export type SearchImageSource =
  | { readonly kind: 'address'; readonly name: string }
  | { readonly kind: 'conversation' }

/**
 * Classify the `image.source` of a search call the way the tool does: whitespace around it is ignored, an
 * http(s) address is an image on the web, and any other text names an image of the conversation.
 * @param image - the call's `image` argument.
 * @returns the source, or undefined when the call names no image source.
 */
export function searchImageSource(image: unknown): SearchImageSource | undefined {
  if (typeof image !== 'object' || image === null) return undefined
  const { source } = image as Record<string, unknown>
  if (typeof source !== 'string') return undefined
  const text = source.trim()
  if (text === '') return undefined
  if (!/^https?:\/\//iu.test(text)) return { kind: 'conversation' }
  try {
    return { kind: 'address', name: new URL(text).hostname }
  } catch {
    // An address that does not parse names itself.
    return { kind: 'address', name: text }
  }
}

function deriveSummary(variant: ToolRowVariant, argsRaw: string): string {
  const parsed = parseArgs(argsRaw)
  if (typeof parsed !== 'object' || parsed === null) return firstLine(argsRaw)
  const args = parsed as Record<string, unknown>
  if (variant === 'search' && Array.isArray(args.queries)) {
    const queries = args.queries.filter((query: unknown): query is string => typeof query === 'string' && query !== '')
    if (queries.length > 0) return queries.map(firstLine).join(', ')
  }
  // A search by image may carry no query text; its image names the call instead. The call names an image of the
  // conversation by a content id or a read-only path, which is no name for a reader: the search row words that summary.
  const image = variant === 'search' ? searchImageSource(args.image) : undefined
  if (image !== undefined) return image.kind === 'address' ? firstLine(image.name) : ''
  const picked = pickString(args, SUMMARY_KEYS[variant])
  if (picked !== undefined) return firstLine(picked)
  for (const v of Object.values(args)) {
    if (typeof v === 'string' && v !== '') return firstLine(v)
  }
  return firstLine(argsRaw)
}

/** Path keys only — never `url` (web_fetch lands on the read variant). */
const FILE_PATH_KEYS = ['path', 'file_path'] as const

/** File-tool variants whose summary may be an openable workspace path. */
const FILE_PATH_VARIANTS: ReadonlySet<ToolRowVariant> = new Set(['read', 'write', 'edit'])

/**
 * Summary material read the same way at every stage from the argument view: a
 * complete `file_path` for file tools, otherwise the `description` text so far.
 * Empty when the view carries neither, so the caller falls back to the raw text.
 */
function argumentSummary(
  variant: ToolRowVariant, args: ToolArgs, cwd?: string, home?: string,
): { summary: string; filePath: string | undefined } {
  if (FILE_PATH_VARIANTS.has(variant)) {
    const path = args.complete('file_path') ? args.text('file_path') : undefined
    // Decoding text can discover an invalid escape and make complete() false.
    const filePath = path !== undefined && path !== '' && args.complete('file_path') ? firstLine(path) : undefined
    return { summary: filePath === undefined ? '' : abbreviateHomePath(relativizeToCwd(filePath, cwd), home), filePath }
  }
  const description = args.text('description')
  return { summary: description === undefined ? '' : firstLine(description), filePath: undefined }
}

/** Summary material read from patch file headers; `targets` keep each file's raw openable path. */
interface PatchSummary {
  summary: string
  filePath: string | undefined
  targets: readonly ToolRowFileTarget[]
}

/**
 * Summary material for `apply_patch`: the files a complete `input` names, parsed
 * by the same `parsePatch` the executor uses. A move reads `source → destination`,
 * and only its destination is openable; a deletion is not. Only a lone added or
 * updated file without a move sets `filePath`. Incomplete or malformed patch text
 * yields an empty summary.
 */
function patchSummary(args: ToolArgs, cwd?: string, home?: string): PatchSummary {
  const patch = args.complete('input') ? args.text('input') : undefined
  let operations: PatchOperation[] = []
  if (patch !== undefined) {
    try {
      operations = parsePatch(patch)
    } catch (error) {
      // PatchParseError: the executor rejects this patch before changing any file, so no file is named.
      if (!(error instanceof PatchParseError)) throw error
    }
  }
  const display = (path: string) => abbreviateHomePath(relativizeToCwd(path, cwd), home)
  const targets = operations.map((operation): ToolRowFileTarget => {
    const moveTo = operation.kind === 'update' ? operation.moveTo : undefined
    return moveTo === undefined
      ? { id: operation.lineNumber, label: display(operation.path), filePath: operation.kind === 'delete' ? undefined : operation.path }
      : { id: operation.lineNumber, from: display(operation.path), label: display(moveTo), filePath: moveTo }
  })
  const summary = targets.map(target => target.from === undefined ? target.label
    : `${target.from}${FILE_TARGET_MOVE}${target.label}`).join(FILE_TARGET_SEPARATOR)
  const only = operations.length === 1 ? operations[0] : undefined
  return {
    summary, targets,
    filePath: only?.kind === 'add' || only?.kind === 'update' && only.moveTo === undefined ? only.path : undefined,
  }
}

function deriveFilePath(variant: ToolRowVariant, argsRaw: string): string | undefined {
  if (!FILE_PATH_VARIANTS.has(variant)) return undefined
  const parsed = parseArgs(argsRaw)
  if (typeof parsed !== 'object' || parsed === null) return undefined
  const picked = pickString(parsed as Record<string, unknown>, FILE_PATH_KEYS)
  return picked === undefined ? undefined : firstLine(picked)
}

/**
 * Format one argument payload when its generic input body becomes visible.
 * @param variant - row presentation selected for the Tool name.
 * @param argsRaw - original argument JSON or incomplete raw text.
 * @returns display body, or null for empty input.
 */
export function formatToolBody(variant: ToolRowVariant, argsRaw: string): string | null {
  if (argsRaw === '') return null
  const parsed = parseArgs(argsRaw)
  if (parsed === undefined) return argsRaw
  // The code row's expanded body IS the program (monospace via the row's
  // variant styling), not the args JSON envelope around it.
  if (variant === 'code' && typeof parsed === 'object' && parsed !== null) {
    const code = (parsed as Record<string, unknown>).code
    if (typeof code === 'string' && code !== '') return code
  }
  return JSON.stringify(parsed, null, 2)
}

/**
 * Derive the full row model from a frozen call slice.
 * @param toolName - wire tool name (dispatch-supplied; survives windowless results).
 * @param block - preparing call, dispatched call, or result from the snapshot.
 * @param cwd - session workspace root; workspace-rooted path summaries display relative to it.
 * @param home - host account home; a leftover POSIX home path displays as `~`.
 * @param formatImage - Optional image formatter; omission preserves image JSON.
 * @returns the row model.
 */
export function toolRowModel(
  toolName: string, block: ToolCallBlock, cwd?: string, home?: string,
  formatImage?: (image: unknown) => string | undefined,
): ToolRowModel {
  const variant = classifyTool(toolName)
  const titleKey = toolTitleKey(toolName)
  const done = 'kind' in block
  const argsRaw = done ? block.call?.argsRaw ?? '' : block.phase === 'start' ? block.argsRaw : null
  // Result metadata marks a settled call that did not finish every requested effect.
  const stopped = done && typeof block.meta === 'object' && block.meta !== null
    && !Array.isArray(block.meta) && (block.meta as Record<string, unknown>).stopped === true
  const patch = toolName === 'apply_patch' ? patchSummary(block.args, cwd, home) : undefined
  const primary = patch ?? argumentSummary(variant, block.args, cwd, home)
  const argumentPath = primary.filePath ?? (argsRaw === null ? undefined : deriveFilePath(variant, argsRaw))
  const recordedPath = done ? recordedAbsolutePath(block.meta, 'path') : undefined
  const usableArgumentPath = (path: string) => isAbsoluteWorkspacePath(path)
    || done && !block.isError && block.parentCallId === undefined
  const canUseArgumentPath = argumentPath !== undefined && usableArgumentPath(argumentPath)
  // A lone added or updated file keeps the whole-summary link; several files or a move link each file.
  const fileTargets = patch !== undefined && (patch.targets.length > 1 || patch.targets.some(target => target.from !== undefined))
    ? patch.targets.map(target => target.filePath === undefined || usableArgumentPath(target.filePath) ? target
      : { ...target, filePath: undefined })
    : undefined
  const filePath = argumentPath === undefined ? undefined
    : recordedPath ?? (canUseArgumentPath ? argumentPath : undefined)
  const state: ToolRowState = !done ? block.phase === 'preparing' ? 'preparing' : 'running'
    : block.error?.code === 'interrupted' ? 'stopped'
      : block.isError || stopped ? 'error' : 'ok'
  // The argument view serves every stage; the raw text is the fallback when it carries nothing useful.
  // An incomplete patch keeps an empty summary instead of falling back to the raw patch text.
  const base = toolName === 'apply_patch' || primary.summary !== '' || argsRaw === null ? primary.summary
    : argsRaw === '' ? block.callId
      : abbreviateHomePath(relativizeToCwd(deriveSummary(variant, argsRaw), cwd), home)
  const summary = [titleKey === 'tool.title.generic' ? toolName : '', base].filter(Boolean).join(' · ')
  // The empty string is "no text" for both derived result fields: a settled
  // call with blank content has nothing to expand, and a blank first line
  // would erase the collapsed error row's summary slot.
  const output = done ? (resultText(block, formatImage) || null) : null
  const errorSummary = state === 'error' && output !== null ? firstLine(output) : null
  const bodyRaw = argsRaw === '' ? null : argsRaw
  return {
    variant,
    titleKey,
    summary,
    filePath,
    fileTargets,
    bodyRaw,
    output,
    errorSummary,
    autoReviewDenial: deriveAutoReviewDenial(block),
    state,
  }
}
