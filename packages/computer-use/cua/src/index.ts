/** Shared CUA tool execution, application consent, and object-runtime integration. */
import { join } from 'node:path'
import { Buffer } from 'node:buffer'
import { tmpdir } from 'node:os'
import { withFileLock } from '@deepseek-ai/dsh-atomic-write'
import type { Context, Volatile } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ComputerUseProviderName } from '@deepseek-ai/dsh-computer-use/types'
import { admitEncodedImages } from '@deepseek-ai/dsh-attachment'
import type { ImageAttachmentRef, ImageRequestTarget } from '@deepseek-ai/dsh-attachment'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { z } from 'zod'
import { NativeClient, NativeError, type NativeClientConfig, type NativeChannelFactory, type NativePrepareObserver } from './native-client.ts'
import { SystemInputControl } from './system-input.ts'
import { registerComputerUseSkill } from './skill.ts'
import { CuaHeldInputs } from './held-inputs.ts'
import { withHeldInputGuidance, withSystemInputGuidance } from './guidance.ts'
import { CuaPermissionStore } from './permission-store.ts'
import { ApplicationAuthorizationResult, installCuaAccess } from './access.ts'
import type { CuaApplicationGrant, CuaApplicationId, CuaSystemPermission } from './access-types.ts'
import type { CuaAppHandle, CuaCompanionLauncher, CuaOperation, CuaOperationInput, CuaOperationSubmitEvent, CuaStartupCapabilities } from './types.ts'
import { ApplicationIcon, AppResult, NativeScreenshotResult, RELATIVE_REPLACEMENT, Request, SystemInputRequest, ScreenshotResult } from './protocol.ts'
import { CuaConfigFields, type CuaScreenshotTargetConfig, type CuaStandaloneRunCodeConfig } from './config.ts'
import { fixedScreenshotTarget, installCuaTools } from './tool-registration.ts'
import { CuaCoordinates } from './coordinates.ts'
import { observeNativeWindows } from './native-observation.ts'
import { ToolArgsError, ToolContextUnavailableError, type ToolDefinition, type ToolExecution } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-subprocess'
import type {} from '@deepseek-ai/dsh-computer-use'
import type {} from '@deepseek-ai/dsh-ptc-runtime'
import type {} from '@deepseek-ai/cordis-plugin-loader'
import { brandString } from '@deepseek-ai/dsh-brand'

export { CuaAccess } from './access.ts'
export type { CuaCompanionLauncher, CuaOperationInput, CuaOperationPrepareEvent, CuaOperationSubmitEvent, CuaStartupCapabilities } from './types.ts'
export type { CuaProgramExtension, CuaPrograms } from './tool-registration.ts'

const DEFAULT_BLOCK_SYSTEM_INPUT = false

/** Native executable and per-operation resource bounds. */
export interface CuaConfig {
  /** Count actions from every Agent using this provider as external input for other connections. Off by default. */
  simulateUserInput: boolean
  /** Override the profile preference. By default, the agent can request system input. */
  blockSystemInput?: boolean | undefined
  /** Ask once per live Session before explicitly requested system keyboard or mouse input. */
  requireSystemInputApproval: boolean
  /**
   * Timeout in milliseconds for application and system-input approval prompts and the first-use notice;
   * `false` disables expiry and waits indefinitely. Only profiles that mount `ui-cua` apply it;
   * other compositions wait indefinitely.
   */
  approvalTimeoutMs: number | false
  /**
   * Preset receiving raw cua; every other Agent, with or without a preset, receives cua_run_code while its
   * program services are available. False registers raw cua globally.
   */
  agentPreset: string | false
  /**
   * Register the `computer-use` skill by default while this provider runs and a skill registry is mounted.
   * Set this field in Cordis configuration files. It is absent from settings forms and changes reload the provider.
   */
  offerSkill: boolean
  /** Disclose full CUA API guidance through the `computer-use` runtime skill when `offerSkill`, `skills`, and `skill` are available. */
  progressiveDisclosure: boolean
  /** Dedicated persistent program limits, independent of the profile's PTC runtime. */
  standaloneRunCode: CuaStandaloneRunCodeConfig
  /**
   * Fixed request-image target for screenshots. Omission resolves the target from the Agent's model
   * route and refuses capture when that route declares no image input.
   */
  screenshotTarget?: CuaScreenshotTargetConfig | undefined
  /** Legacy grants imported once into profile-scoped storage; later edits are ignored. */
  allowedApps: Array<Omit<CuaApplicationGrant, 'id'> & {
    /** Unbranded digest at the profile configuration boundary; admitted by the Config schema. */
    id: string
  }>
  /** Absolute helper executable, inside the signed application on macOS. Omit to use the prebuilt helper. */
  helperPath?: string
  /** Retained for existing profiles. The provider starts a prebuilt helper and ignores this timeout. */
  buildTimeoutMs: number
  /** Deadline for one native operation, including capture and AX traversal. */
  timeoutMs: number
  /** Maximum time to connect to or start the shared native helper. */
  connectTimeoutMs: number
  /** Screenshot deadline including time queued behind other native operations. */
  screenshotTimeoutMs: number
  /** Deadline for each individual Accessibility system call. */
  axTimeoutMs: number
  /** Maximum bytes retained for one helper response frame. */
  maxResponseBytes: number
  /** Maximum matches when a search query is provided. */
  maxAppMatches: number
  /** Provider-specific clipboard byte limit for paste. */
  maxClipboardBytes: number
  /** Provider-specific paste wait budget in milliseconds. */
  pasteReadTimeoutMs: number
  /** Maximum UTF-8 bytes admitted for one helper request frame. */
  maxRequestBytes: number
  /** Duration in milliseconds of one same-window drag. */
  dragDurationMs: number
  /** Maximum explicitly requested mouse-button hold in milliseconds; zero allows immediate release only. */
  maxClickHoldMs: number
  /** Number of movement segments dispatched during a drag. */
  dragSteps: number
  /** Delay in milliseconds after each Unicode key-down or key-up event. */
  textEventIntervalMs: number
  /** Native connection cleanup, socket-write and launcher termination budget in milliseconds. */
  graceMs: number
  /** Default node limit when an accessibility read omits maxElements. */
  maxElements: number
  /** Default depth limit when an accessibility read omits maxDepth. */
  maxDepth: number
}

/** Validate shared configuration for native providers. */
export const CuaConfig = Schema.object(CuaConfigFields) satisfies Schema<Record<string, unknown>, CuaConfig>


function executionAgent(execution: Readonly<ToolExecution>): Agent {
  if (!execution.agent) throw new ToolContextUnavailableError('dsh-cua requires an agent-owned execution')
  return execution.agent
}

/**
 * Describe one request issue for the model. A union that no accepted form matches lists each form's own
 * issues, so the model learns which field to add or remove, such as a missing `params.y`.
 * @param issue - one issue from parsing the request.
 * @param base - path of the value the issue belongs to.
 * @returns a single-line violation naming the field and the reason.
 */
function requestViolation(issue: z.core.$ZodIssue, base: readonly PropertyKey[] = []): string {
  const path = [...base, ...issue.path]
  const field = path.length > 0 ? path.map(String).join('.') : 'arguments'
  if (issue.code !== 'invalid_union' || issue.errors.length === 0) return `${field}: ${issue.message}`
  const forms = issue.errors.map(form => `(${form.map(nested => requestViolation(nested, path)).join('; ')})`)
  return `${field}: matches none of the accepted forms: ${forms.join(' or ')}`
}

/** Parse the tool request; refinements the parameter schema cannot express fail as argument errors. */
function parseRequest<T>(schema: z.ZodType<T>, args: unknown): T {
  // Do not advertise the retired option. Its old false value already meant screenshot pixels.
  if (args && typeof args === 'object' && 'method' in args && typeof args.method === 'string'
    && ['mouseMove', 'click', 'drag', 'scroll'].includes(args.method) && 'params' in args
    && args.params && typeof args.params === 'object' && 'relative' in args.params) {
    const { relative, ...params } = args.params
    if (relative !== false && relative !== undefined) {
      const motion = 'moveBy' in params && params.moveBy === true
      throw new ToolArgsError([motion ? 'params.relative: Omit relative for moveBy' : `params.relative: ${RELATIVE_REPLACEMENT}`])
    }
    args = { ...args, params }
  }
  const parsed = schema.safeParse(args)
  if (!parsed.success) throw new ToolArgsError(parsed.error.issues.map(issue => requestViolation(issue)))
  return parsed.data
}

/** Native cancellation after the caller cancelled keeps its diagnostic; the tool registry records it as `ABORTED`. */
/** The key or text that a keyboard operation is about to send, as the operation named it. */
function keyboardInput(method: CuaOperation['method'], params: CuaOperation['params']): CuaOperationInput | undefined {
  if ((method === 'typeText' || method === 'paste') && 'text' in params) return { type: 'text', text: params.text }
  if (method === 'pressKey' && 'key' in params) {
    return { type: 'key', key: params.key, modifiers: ('modifiers' in params ? params.modifiers : undefined) ?? [] }
  }
  if (method === 'sendKeyEvent' && 'key' in params && 'direction' in params) {
    return { type: 'key', key: params.key, modifiers: [], direction: params.direction }
  }
  return undefined
}

function callerCancelled(error: NativeError): Error {
  const cancelled = new Error(error.message, { cause: error })
  cancelled.name = 'AbortError'
  return cancelled
}

interface CuaExecution extends ToolExecution {
  agent: Agent
  nativeClient: NativeClient
  coordinates: CuaCoordinates
}

const nativeDiscoveryRows = z.array(z.record(z.string(), z.json()))
/** The reply of `activate` or `show`, with the window that the provider brought to the foreground or restored. */
const ReportedWindow = z.object({ windowId: z.string().min(1).nullish() }).catchall(z.json())
/** Operations that accept the system-input option and so report an input route. */
const routedInputMethods: ReadonlySet<string> = new Set(['mouseMove', 'toggleMouse', 'click', 'drag', 'pressKey', 'sendKeyEvent'])

type ScreenshotValue = z.infer<typeof ScreenshotResult> & { attachment: { [K in keyof ImageAttachmentRef]: ImageAttachmentRef[K] } }

/** Native values stay available to programs; only metadata and the stored image enter model content. */
function renderResult(args: unknown, value: JsonValue): ContentBlock[] {
  if ((args as CuaOperation).method !== 'screenshot') return [{ type: 'text', text: JSON.stringify(value) }]
  const { data: _data, mimeType: _mimeType, attachment, ...metadata } = value as ScreenshotValue
  return [{ type: 'text', text: JSON.stringify(metadata) }, { type: 'image', attachment }]
}

/** Resolve the attachment store and the request-image target before requesting a screenshot. */
async function screenshotStore(ctx: Context, execution: Readonly<CuaExecution>, configured: CuaScreenshotTargetConfig | undefined) {
  const attachments = ctx.get('attachments')
  if (!attachments) throw new ToolContextUnavailableError('CUA screenshots require an attachment store')
  if (configured !== undefined) {
    return { attachments, target: (image: ImageAttachmentRef): ImageRequestTarget => fixedScreenshotTarget(configured, image) }
  }
  const agent = execution.agent
  const routed = agent.session.requestHeader()?.config
  const provider = routed?.provider ?? agent.options.provider
  const model = routed?.model ?? agent.options.model
  const llm = ctx.get('llm')
  if (provider === undefined || model === undefined || llm === undefined) {
    throw new ToolContextUnavailableError('CUA screenshot model route could not be resolved')
  }
  const info = await llm.resolveModelInfo(provider, model, execution.signal)
  execution.signal.throwIfAborted()
  if (!info.inputModalities?.includes('image')) {
    throw new NativeError('MODEL_DOES_NOT_SUPPORT_IMAGES', `CUA screenshots require model "${model}" to declare image input`)
  }
  return { attachments, target: (image: ImageAttachmentRef) => llm.imageRequestTarget(provider, model, image) }
}

/** Window read on a session's authorized native connection. */
export interface CuaWindowRead {
  agent: Agent
  client: NativeClient
  access: Pick<ReturnType<typeof installCuaAccess>, 'readCached'>
  appHandle: CuaAppHandle
  windowId: string
}

/** Prepared platform executable, transport, platform-specific instructions and startup capabilities. */
export interface CuaBackend {
  helperPath: string
  createChannel: NativeChannelFactory
  /**
   * Stop the provider's shared transport after every Agent and permission connection has closed.
   * @returns Transport shutdown completion.
   */
  disposeNative?(): Promise<void>
  /**
   * Select platform operation instructions for the exposed tool form.
   * @param kind Raw cua calls or standalone cua_run_code programs.
   * @param systemInput Whether explicit system input is available in this profile.
   * @returns Instructions before shared capability guidance and configured limits are added.
   */
  getGuidance(kind: 'raw' | 'standalone', systemInput: boolean): string
  capabilities: CuaStartupCapabilities
  /** Preserve discovery PIDs when getApp accepts a decimal PID as an exact process selector. */
  acceptsPidSelector?: boolean
  /** Opt in to connection-scoped getHeldInputs and releaseHeldInputs; omission preserves the provider's existing protocol. */
  heldInputState?: boolean
  /** Registers a window read. The returned receipt handler sees the native reply only after Host decoding succeeds. */
  windowRead?: (read: CuaWindowRead) => (reply: JsonValue) => void
  /**
   * Build native permission parameters for the selected action and Client language.
   * @param method Native permission action.
   * @param permission System privilege selected by the user.
   * @param locale Current Client language.
   * @returns Parameters accepted by the provider's native implementation.
   */
  permissionParameters: (method: 'requestPermission' | 'openPermissionSettings', permission: CuaSystemPermission, locale: string) => Record<string, JsonValue>
}

function resolveApprovalTimeoutMs(ctx: Context, approvalTimeoutMs: number | false): number | undefined {
  // Only the `ui-cua` Client shows the countdown and can hold it; elsewhere an approval would expire unseen.
  if (approvalTimeoutMs === false || ctx.get('cuaInputPreference') === undefined) return undefined
  return approvalTimeoutMs
}

/**
 * Install authorized CUA calls and Agent-owned native connections, and the `computer-use` skill while `offerSkill` is on.
 * @param ctx - Provider context with computer-use, subprocess, tools, prompt, and Agent services.
 * @param config - Validated resource limits, live application grants, and the skill switch.
 * @param backend - Platform-owned executable, connection factory, and instructions.
 * @returns The native connection configuration, for provider-owned connections beyond the Agent's.
 */
export function installCua(ctx: Context, config: CuaConfig, backend: CuaBackend): NativeClientConfig {
  const { helperPath } = backend
  if (config.simulateUserInput) {
    ctx.logger.warn('CUA simulateUserInput is enabled for all sessions using this provider. '
      + 'Other connections to the same helper treat their actions as external input.')
  }
  const preference = ctx.get('cuaInputPreference')
  const blocked = () => config.blockSystemInput ?? preference?.blocked.get() ?? DEFAULT_BLOCK_SYSTEM_INPUT
  const approvalTimeoutMs = resolveApprovalTimeoutMs(ctx, config.approvalTimeoutMs)
  const native: NativeClientConfig = {
    helperPath, cwd: process.cwd(), timeoutMs: config.timeoutMs, axTimeoutMs: config.axTimeoutMs,
    ...config.simulateUserInput && { simulateUserInput: true },
    connectTimeoutMs: config.connectTimeoutMs, screenshotTimeoutMs: config.screenshotTimeoutMs,
    maxRequestBytes: config.maxRequestBytes, maxResponseBytes: config.maxResponseBytes, graceMs: config.graceMs,
    textEventIntervalMs: config.textEventIntervalMs, maxClickHoldMs: config.maxClickHoldMs,
  }
  const access = installCuaAccess(ctx, {
    systemInputBlocked: backend.capabilities.systemInput ? blocked : undefined,
    systemInputEntry: config.blockSystemInput === undefined ? preference?.entry ?? ctx.fiber.entry
      : preference ? undefined : ctx.fiber.entry,
    native, createChannel: backend.createChannel,
    permissionParameters: backend.permissionParameters,
    approvalTimeoutMs,
    macos: backend.capabilities.platform === 'macos',
    store: new CuaPermissionStore(ctx, config.allowedApps.map(grant => ({ ...grant, id: grant.id as CuaApplicationId })), config.timeoutMs),
  })
  ctx.effect(function* () {
    yield ctx.computerUse.register(brandString<ComputerUseProviderName>('dsh-cua'))
    yield async () => {
      try { await access.dispose() } finally {
        try { await backend.disposeNative?.() }
        catch (error) { ctx.logger.error(new AggregateError([error], 'dsh-cua helper cleanup failed')) }
      }
    }
    if (preference && config.blockSystemInput === undefined && backend.capabilities.systemInput) {
      const runtime = ctx.plugin((scope: Context, inputBlocked: boolean) => {
        installCuaRuntime(scope, config, backend, native, access, !inputBlocked)
      }, blocked())
      yield runtime.dispose
      yield preference.onChange(() => { void runtime.update(blocked(), true) })
    } else {
      yield installCuaRuntime(ctx, config, backend, native, access, backend.capabilities.systemInput === true && !blocked())
    }
  }, 'dsh-cua.provider')
  // When agentPreset is false with progressiveDisclosure on, mountCuaSkill owns the global `computer-use` registration.
  if (config.offerSkill && (config.agentPreset !== false || !config.progressiveDisclosure)) {
    ctx.inject(['skills'], registerComputerUseSkill)
  }
  return native
}

function installCuaRuntime(ctx: Context, config: CuaConfig, backend: CuaBackend, native: NativeClientConfig,
  access: ReturnType<typeof installCuaAccess>, systemInput: boolean): () => void | Promise<void> {
  const heldInputs = backend.heldInputState ? new CuaHeldInputs(ctx) : undefined
  const systemInputControl = systemInput
    ? new SystemInputControl(ctx, config.requireSystemInputApproval, resolveApprovalTimeoutMs(ctx, config.approvalTimeoutMs))
    : undefined
  const requestSchema = systemInput ? SystemInputRequest : Request
  const formatGuidance = (text: string): string => {
    const inputGuidance = heldInputs ? withHeldInputGuidance(text) : text
    const instructions = systemInput ? withSystemInputGuidance(inputGuidance) : inputGuidance
    return `${instructions}\n\nAccessibility tree defaults: maxElements=${config.maxElements}, maxDepth=${config.maxDepth}.\n\nMaximum click holdMs: ${config.maxClickHoldMs} ms.`
  }
  const guidance = formatGuidance(backend.getGuidance('raw', systemInput))
  const programGuidance = formatGuidance(backend.getGuidance('standalone', systemInput))
  const clients = new Map<Agent, Pick<CuaExecution, 'nativeClient' | 'coordinates'>>()
  const lifetime = new AbortController()
  const pending = new Map<Promise<unknown>, Agent>()
  const ownerCleanups = new Map<Agent, {
    close: () => Promise<void>
    release: () => Promise<void>
    signal: AbortSignal
  }>()
  const closedOwners = new WeakSet<Agent>()
  function retire(agent: Agent, client: NativeClient): void {
    if (clients.get(agent)?.nativeClient !== client) return
    clients.delete(agent)
    access.forget(agent)
  }
  function ownerFor(agent: Agent) {
    if (closedOwners.has(agent) || ctx.agents.get(agent.id) !== agent) throw new ToolContextUnavailableError('dsh-cua agent has been disposed')
    const existing = ownerCleanups.get(agent)
    if (existing) return existing
    const controller = new AbortController()
    let closing: Promise<void> | undefined
    const close = (): Promise<void> => {
      closedOwners.add(agent)
      controller.abort()
      return closing ??= Promise.resolve().then(async () => {
        try {
          await clients.get(agent)?.nativeClient.dispose()
        } finally {
          await Promise.allSettled([...pending].filter(([, owner]) => owner === agent).map(([task]) => task))
          clients.delete(agent)
          access.forget(agent)
          ownerCleanups.delete(agent)
        }
      })
    }
    const release = agent.ctx.effect(() => close, 'dsh-cua.agent')
    const owner = { close, release, signal: controller.signal }
    ownerCleanups.set(agent, owner)
    return owner
  }
  return ctx.effect(function* () {
    if (heldInputs) yield* heldInputs.install()
    yield async () => {
      lifetime.abort()
      await Promise.allSettled(pending.keys())
      const owners = [...ownerCleanups.values()]
      const results = await Promise.allSettled(owners.map(owner => owner.close()))
      const releases = await Promise.allSettled(owners.map(owner => owner.release()))
      const errors: unknown[] = []
      for (const result of [...results, ...releases]) if (result.status === 'rejected') errors.push(result.reason)
      if (errors.length > 0) ctx.logger.error(new AggregateError(errors, 'dsh-cua helper cleanup failed'))
    }
    /** Announce one operation and submit it to the native client; listener failures are only logged. */
    const submit = async (execution: Readonly<CuaExecution>, method: CuaOperation['method'], params: CuaOperation['params'],
      nativeParams: Record<string, JsonValue>, signal: AbortSignal, useSystemInput?: boolean): Promise<JsonValue> => {
      signal.throwIfAborted()
      const client = execution.nativeClient
      const sessionId = execution.agent.id
      const application = 'appHandle' in params ? access.selectedApplication(client, params.appHandle as CuaAppHandle) : undefined
      const windowId = 'windowId' in params ? params.windowId : undefined
      const finished = Promise.withResolvers<Awaited<CuaOperationSubmitEvent['finished']>>()
      let reported: Awaited<CuaOperationSubmitEvent['finished']> = {}
      const submitted: CuaOperationSubmitEvent = { sessionId, method, finished: finished.promise,
        ...application && { target: { appId: application.id, appName: application.name, ...windowId !== undefined && { windowId } } },
        ...useSystemInput !== undefined && { useSystemInput } }
      try { ctx.emit('cua/operation-submit', submitted) }
      catch (error) { ctx.logger.warn('cua/operation-submit listener failed: %s', error) }
      // The helper sends a prepare frame only to a request that passes an observer, so a Host without a listener of
      // cua/operation-prepare submits the request exactly as it would without the event.
      const observePrepare: NativePrepareObserver = async ({ pointer }) => {
        const input = pointer ? { type: 'pointer' as const, ...pointer } : keyboardInput(method, params)
        try {
          await ctx.parallel('cua/operation-prepare', { sessionId, method, ...windowId !== undefined && { windowId }, ...input && { input } })
        } catch (error) { ctx.logger.warn('cua/operation-prepare listener failed: %s', error) }
      }
      const observed = ctx.events.dispatch('parallel', ['cua/operation-prepare']).length ? observePrepare : undefined
      try {
        const result = await client.request(method, nativeParams, signal, execution.callId, observed)
        if (method !== 'activate' && method !== 'show') return result
        const reply = ReportedWindow.safeParse(result)
        if (!reply.success) return result
        const { windowId, ...action } = reply.data
        if (windowId) reported = { windowId }
        // The window of an activation is for the listeners of the event; the model reads the action result alone.
        return method === 'activate' ? action : result
      } finally { finished.resolve(reported) }
    }
    const callNative = async (request: CuaOperation, execution: Readonly<CuaExecution>, useSystemInput?: boolean,
      followsPress = false) => {
      const { method, params: parsedParams } = request
      const params = execution.coordinates.parameters(request)
      const agent = execution.agent
      const signal = execution.signal
      signal.throwIfAborted()
      const client = execution.nativeClient
      // Earlier helpers accept an explicit false only for mouseMove.
      if (method !== 'mouseMove' && !useSystemInput) delete params.useSystemInput
      else if (useSystemInput !== undefined) params.useSystemInput = useSystemInput
      if (heldInputs && (method === 'sendKeyEvent' || method === 'toggleMouse') && params.direction === 'down') {
        const owner = await heldInputs.ready(agent)
        owner.track(client, ctx.agents.turnBoundaryOf(agent.session).openTurnStartSeq !== null)
      }
      const nativeParams = method === 'findApps'
        ? { ...params, maxAppMatches: config.maxAppMatches }
        : method === 'paste'
          ? { ...params, maxClipboardBytes: config.maxClipboardBytes, pasteReadTimeoutMs: config.pasteReadTimeoutMs,
            maxElements: config.maxElements, maxDepth: config.maxDepth }
          : method === 'getState'
            ? { maxElements: config.maxElements, maxDepth: config.maxDepth, ...params }
            : method === 'drag' ? { ...params, durationMs: config.dragDurationMs, steps: config.dragSteps }
              : params
      // Only the provider knows the route of a held mouse button's press, which its release follows.
      const inputRoute = routedInputMethods.has(method) && !followsPress ? useSystemInput === true : undefined
      const requestNative = () => submit(execution, method, parsedParams, nativeParams, signal, inputRoute)
      const confirmRead = (request.method === 'getState' || request.method === 'screenshot') && request.params.windowId
        ? backend.windowRead?.({ agent, client, access, appHandle: request.params.appHandle as CuaAppHandle,
          windowId: request.params.windowId })
        : undefined
      if (method === 'screenshot') {
        const { attachments, target } = await screenshotStore(ctx, execution, config.screenshotTarget)
        const reply = await requestNative()
        const screenshot = NativeScreenshotResult.parse(reply)
        if (screenshot.windowId !== parsedParams.windowId) throw new NativeError('NATIVE_PROTOCOL', 'Native screenshot belongs to another window')
        signal.throwIfAborted()
        const stage = async <T>(name: string, operation: () => Promise<T>): Promise<T> => {
          try { return await operation() } catch (error) {
            signal.throwIfAborted()
            const code = attachments.isAttachmentError(error) ? error.code : 'SCREENSHOT_IMAGE_FAILED'
            const summary = error instanceof Error ? error.message.slice(0, 300) : 'Image processing failed'
            const cause = error instanceof Error && error.cause instanceof Error ? ` Cause: ${error.cause.message.slice(0, 300)}` : ''
            throw new NativeError(code, `Screenshot ${name} failed for window ${screenshot.windowId} `
              + `(${screenshot.pixelWidth}x${screenshot.pixelHeight}, ${screenshot.data.length} encoded bytes): `
              + `${summary}${cause} No screenshot was delivered; capture fresh state before using image coordinates.`, { cause: error })
          }
        }
        const refs = await stage('image admission', () => admitEncodedImages(attachments, [{ data: screenshot.data, mediaType: screenshot.mimeType }]))
        signal.throwIfAborted()
        let attachment = refs[0] as ImageAttachmentRef
        const original = attachment.originalDimensions ?? attachment
        if (original.width !== screenshot.pixelWidth || original.height !== screenshot.pixelHeight) {
          throw new NativeError('NATIVE_PROTOCOL', 'Native screenshot dimensions disagree with its decoded image')
        }
        const image = await stage('model image preparation', () => attachments.readImageRequest(attachment, target(attachment), signal))
        signal.throwIfAborted()
        if (image.width !== attachment.width || image.height !== attachment.height) {
          attachment = await stage('image storage', () => attachments.saveImage({ data: image.data, mediaType: image.mediaType }))
          signal.throwIfAborted()
        }
        execution.coordinates.screenshot(parsedParams.appHandle as CuaAppHandle, screenshot.windowId, screenshot.bounds, image)
        confirmRead?.(reply)
        return { ...screenshot, mimeType: image.mediaType, data: Buffer.from(image.data).toString('base64'),
          pixelWidth: image.width, pixelHeight: image.height, coordinateSpace: 'screenshot-pixels', attachment }
      }
      let attended = false
      if (method === 'getApp') {
        attended = await access.confirmFirstUse(agent, signal)
        signal.throwIfAborted()
      }
      const result = method === 'paste'
        ? await withFileLock(join(tmpdir(), 'dsh-cua-system-clipboard'), requestNative, { waitMs: config.timeoutMs, signal })
        : await requestNative()
      if (method === 'getApp') {
        const prepared = AppResult.parse(result)
        // Protocol 1 helpers can return an explicit session-only restriction.
        const { authorization: { persistable: legacyPersistable, ...identity }, applicationIcon } = z.object({
          authorization: ApplicationAuthorizationResult.extend({ persistable: z.boolean().optional() }),
          applicationIcon: ApplicationIcon.optional(),
        }).parse(result)
        await access.select(agent, client, prepared.appHandle, identity, signal, applicationIcon, legacyPersistable, attended)
        signal.throwIfAborted()
        const selected = prepared.running
          ? prepared
          : AppResult.parse(await access.run(client, prepared.appHandle, signal,
            signal => submit(execution, 'launchApp', { appHandle: prepared.appHandle }, { appHandle: prepared.appHandle }, signal)))
        if (selected.appHandle !== prepared.appHandle) throw new NativeError('NATIVE_PROTOCOL', 'Launched application has another handle')
        return selected
      }
      signal.throwIfAborted()
      if ((method === 'listApps' || method === 'findApps') && !backend.acceptsPidSelector) {
        return nativeDiscoveryRows.parse(result).map(({ pid: _pid, ...record }) => record)
      }
      if (method === 'getCapabilities') {
        const runtime = z.record(z.string(), z.json()).parse(result)
        const capabilities = backend.capabilities
        return {
          ...runtime,
          platform: capabilities.platform, systemInput,
          methods: [...capabilities.methods],
          appLevelAccessibility: capabilities.appLevelAccessibility,
          keyboard: [...capabilities.keyboard],
          browser: capabilities.browser,
          coordinateSpace: capabilities.coordinateSpace,
        }
      }
      if (request.method === 'getState' || request.method === 'listWindows') {
        const observation = observeNativeWindows(request, result, execution.coordinates)
        confirmRead?.(result)
        return observation
      }
      return result
    }
    const tool: ToolDefinition = {
      name: 'cua',
      description: 'Inspect desktop access, select an application and window, read accessibility state, capture screenshots or dispatch input. Use appHandle from getApp; verify actions by reading fresh state.',
      parameters: { ...z.record(z.string(), z.json()).parse(z.toJSONSchema(requestSchema)), type: 'object' },
      output: { schema: {}, render: renderResult },
      async execute(args, execution) {
        const request = parseRequest(requestSchema, args)
        const agent = executionAgent(execution)
        execution.signal.throwIfAborted()
        lifetime.signal.throwIfAborted()
        const owner = ownerFor(agent)
        const inputOwner = await heldInputs?.ready(agent)
        const signal = AbortSignal.any([
          execution.signal, lifetime.signal, owner.signal, ...inputOwner ? [inputOwner.controller.signal] : [],
        ])
        signal.throwIfAborted()
        const operation = (async () => {
          const previous = clients.get(agent)?.nativeClient
          if (previous?.disposed) {
            try { await previous.dispose() } catch (error) {
              retire(agent, previous)
              throw error
            }
            if (!('appHandle' in request.params)) retire(agent, previous)
          }
          signal.throwIfAborted()
          let connection = clients.get(agent)
          if ('appHandle' in request.params && !connection) {
            throw new NativeError('APP_ACCESS_REQUIRED', 'Select the application with getApp before reading or controlling it')
          }
          if (!connection) {
            connection = {
              nativeClient: new NativeClient(ctx, native, backend.createChannel, (message) => { ctx.logger.debug(message) }),
              coordinates: new CuaCoordinates(),
            }
            clients.set(agent, connection)
          }
          const { nativeClient, coordinates } = connection
          const followsPress = !!heldInputs && request.method === 'toggleMouse' && request.params.direction === 'up'
          const route = followsPress
            ? undefined : systemInputControl?.resolve(agent, 'useSystemInput' in request.params && request.params.useSystemInput === true)
          if (route?.prepare) coordinates.parameters(request)
          const dispatch = async (signal: AbortSignal) => {
            const scoped = { ...execution, agent, signal, nativeClient, coordinates }
            const result = await callNative(request, scoped, route?.useSystemInput, followsPress)
            signal.throwIfAborted()
            return result
          }
          const targetAppHandle = 'appHandle' in request.params ? request.params.appHandle : undefined
          const result = targetAppHandle !== undefined
            ? access.run(nativeClient, targetAppHandle as CuaAppHandle, signal, async (authorized) => {
              if (route?.prepare && backend.capabilities.methods.includes('activate')) {
                coordinates.parameters(request)
                try {
                  const activation: Record<string, JsonValue> = { appHandle: targetAppHandle }
                  if (request.method === 'mouseMove' && 'moveBy' in request.params) activation.windowId = request.params.windowId
                  await nativeClient.request('activate', activation, authorized)
                } catch (error) {
                  if (!authorized.aborted && error instanceof NativeError) {
                    if (error.code === 'POINTER_OUTSIDE_WINDOW') throw error
                    throw new NativeError(
                      'SYSTEM_INPUT_APPROVED',
                      `The user approved system input for this session, so you may now use useSystemInput: true. No input was sent for this call because reactivating the target application failed (${error.message}). Check the failure and window state before retrying.`,
                      { cause: error },
                    )
                  }
                  throw error
                }
                authorized.throwIfAborted()
              }
              return dispatch(authorized)
            }, route?.prepare)
            : dispatch(signal)
          return result.finally(() => {
            if (nativeClient.cleanupSettled) retire(agent, nativeClient)
          })
        })()
        pending.set(operation, agent)
        try {
          return await operation
        } catch (error) {
          if (execution.signal.aborted && error instanceof NativeError && error.code === 'NATIVE_CANCELLED') throw callerCancelled(error)
          throw error
        } finally {
          pending.delete(operation)
        }
      },
    }
    yield installCuaTools(ctx, config, tool, guidance, programGuidance, agent => heldInputs?.release(agent) ?? Promise.resolve())
  }, 'dsh-cua.runtime')
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Available while the profile enables native Computer Use. */
    cuaEnabled: true
    /** Applied ui-cua preference for the active native provider. */
    cuaInputPreference: {
      blocked: Volatile<boolean>
      entry: Context['fiber']['entry']
      onChange: (listener: () => void) => () => void
    }
    /** ui-cua preference that stops window previews, and the plugins that display them. */
    cuaPreviewPreference: {
      blocked: Volatile<boolean>
      /** Observe a change of the preference. Returns the disposer removing the listener. */
      onChange: (listener: () => void) => () => void
      /** Declare a loaded plugin that displays previews. Returns the disposer withdrawing the declaration. */
      register: () => () => void
      /** Whether a loaded plugin displays previews. */
      available: () => boolean
    }
    /** ui-cua preference that switches operation animations to static reduced motion, and the plugins that display them. */
    cuaAnimationPreference: {
      blocked: Volatile<boolean>
      /** Observe a change of the preference. Returns the disposer removing the listener. */
      onChange: (listener: () => void) => () => void
      /** Declare a loaded plugin that displays operation animations. Returns the disposer withdrawing the declaration. */
      register: () => () => void
      /** Whether a loaded plugin displays operation animations. */
      available: () => boolean
    }
    /** Companion launch of the loaded platform provider; absent where its helper holds no grant worth sharing. */
    cuaCompanionLauncher: CuaCompanionLauncher
    /** Bundled capture helper executable path from a platform provider that ships it outside app-cast. */
    cuaAppCastHelperPath: string
  }
}

/** Settings owned by the ui-cua profile entry. */
export interface Config {
  /** Load the native provider and window previews for this profile. */
  enabled: Volatile<boolean>
  /** Hide and reject explicit requests for the system mouse or keyboard. */
  blockSystemInput: Volatile<boolean>
  /** Stop the window previews that other plugins display for CUA operations. */
  blockPreview: Volatile<boolean>
  /** Switch the border and pointer animations that other plugins display for CUA operations to static reduced motion. */
  blockAnimations: Volatile<boolean>
}
/** Expose the switches through the standard profile configuration form. */
export const Config = Schema.object({
  enabled: Schema.boolean().default(true).volatile(),
  blockSystemInput: Schema.boolean().default(DEFAULT_BLOCK_SYSTEM_INPUT).volatile(),
  blockPreview: Schema.boolean().default(false).volatile(),
  blockAnimations: Schema.boolean().default(false).volatile(),
})

/**
 * Publish the profile's preferences: the input policy reloads dependent native tool registrations when the form
 * changes it, while the preview and animation preferences reach plugins that display those effects.
 * @param ctx The ui-cua entry context.
 * @param config Validated profile settings.
 */
export function apply(ctx: Context, config: Config): void {
  // One preference's consumers do not reload for a change of another.
  const onChange = (field: keyof Config) => (listener: () => void): () => void =>
    ctx.on('loader/volatile-update', (paths) => { if (paths.some(path => path[0] === field)) listener() })
  ctx.reflect.provide('cuaEnabled', true, () => config.enabled.get())
  onChange('enabled')(() => { ctx.reflect.notify(['cuaEnabled']) })
  const registerable = (field: 'blockPreview' | 'blockAnimations', label: string) => {
    const consumers = new Set<symbol>()
    return {
      blocked: config[field],
      onChange: onChange(field),
      register: () => {
        const token = Symbol(label)
        consumers.add(token)
        return () => { consumers.delete(token) }
      },
      available: () => consumers.size > 0,
    }
  }
  ctx.provide('cuaInputPreference', {
    blocked: config.blockSystemInput, entry: ctx.fiber.entry, onChange: onChange('blockSystemInput'),
  })
  ctx.provide('cuaPreviewPreference', registerable('blockPreview', 'cua-preview'))
  ctx.provide('cuaAnimationPreference', registerable('blockAnimations', 'cua-animation'))
}
