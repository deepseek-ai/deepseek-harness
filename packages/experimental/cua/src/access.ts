/** Browser controls for the provider's application decisions and native permission work. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-config-editor'
import type {} from '@deepseek-ai/dsh-ptc-runtime'
import { resolvePersistentExecution } from '@deepseek-ai/dsh-ptc-runtime-node/configuration'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { ApplicationAccess, type AccessOptions } from './application-access.ts'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { z } from 'zod'
import { ApplicationIcon } from './protocol.ts'
import { NativeClient, type NativeClientConfig, type NativeChannelFactory } from './native-client.ts'
import type { CuaApplicationId, CuaApplicationState, CuaSystemPermission, CuaSystemPermissionState } from './access-types.ts'
export { ApplicationAuthorizationResult } from './application-access.ts'
export type * from './access-types.ts'

interface ControlOptions extends AccessOptions {
  systemInputEntry?: Context['fiber']['entry']
  systemInputBlocked?: (() => boolean) | undefined
  native: NativeClientConfig
  createChannel: NativeChannelFactory
  permissionParameters: (method: 'requestPermission' | 'openPermissionSettings', permission: CuaSystemPermission, locale: string) => Record<string, JsonValue>
}
type Control = (method: string, params: Record<string, JsonValue>) => Promise<JsonValue>
const permissionProcess = z.object({ path: z.string().optional(), name: z.string().optional() })
const macPermissionProcess = permissionProcess.extend({ pid: z.number().int().positive() })
const systemPermissions = z.discriminatedUnion('platform', [z.object({
  platform: z.literal('darwin'), accessibility: z.boolean(), screenRecording: z.boolean(),
  helper: macPermissionProcess, parent: macPermissionProcess,
  launchApplication: z.object({ name: z.string().min(1), path: z.string().min(1), icon: ApplicationIcon.optional() }).optional(),
}), z.object({
  platform: z.literal('windows'), sessionLocked: z.boolean().nullable(), captureAvailable: z.boolean(),
  elevated: z.boolean(), helper: permissionProcess,
})])

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Native permission controls and executor-owned application consent. */
    cuaAccess: CuaAccess
  }
}

/** Browser controls for provider-owned native permission and application decisions. */
export class CuaAccess extends TypertRemoteService {
  /**
   * @param ctx Provider context.
   * @param policy Application decision owner.
   * @param control Serialized native permission dispatch.
   * @param permissionParameters Provider-owned native parameters for the selected action and Client language.
   * @param systemInputBlocked Current profile setting when the provider supports explicit system input.
   * @param systemInputEntry Entry owning the applied input policy.
   */
  constructor(ctx: Context, private readonly policy: ApplicationAccess,
    private readonly control: Control, private readonly permissionParameters: ControlOptions['permissionParameters'],
    private readonly systemInputBlocked?: () => boolean,
    private readonly systemInputEntry?: Context['fiber']['entry']) {
    super(ctx, 'cuaAccess')
  }

  /** Read the provider policy independently of native permissions.
   * @returns The applied setting and whether the active profile can edit it. Null means unsupported.
   */
  @Remote
  systemInputConfiguration(): { blocked: boolean | null; writable: boolean } {
    const entry = this.systemInputEntry
    return { blocked: this.systemInputBlocked?.() ?? null,
      writable: this.systemInputBlocked !== undefined && entry !== undefined && this.ctx.get('configEditor')?.entries().includes(entry) === true }
  }

  /** Save the input policy and reload the provider with its corresponding tool schema.
   * @param blocked Whether to prohibit explicit system input.
   * @returns Completion after profile persistence and provider reconciliation.
   */
  @Remote
  async setSystemInputBlocked(blocked: boolean): Promise<void> {
    const editor = this.ctx.get('configEditor')
    const entry = this.systemInputEntry
    if (this.systemInputBlocked === undefined || !editor || !entry) throw new Error('System input has no editable provider entry')
    await editor.edit(entry, current => ({ ...current, blockSystemInput: blocked }))
  }

  /** Read whether a loaded plugin displays window previews.
   * @returns False hides the preference.
   */
  @Remote
  previewAvailable(): boolean { return this.ctx.get('cuaPreviewPreference')?.available() ?? false }

  /** Read PTC execution state separately from native permission checks.
   * @returns Whether the shared runtime retains memory and has an editable profile entry.
   */
  @Remote
  ptcConfiguration(): { persistent: boolean; writable: boolean } {
    const runtime = this.ctx.get('ptcRuntime')
    return {
      persistent: runtime?.retainsState === true,
      writable: this.ctx.get('configEditor')?.entries().some(entry => entry.options.id === 'ptc-runtime') ?? false,
    }
  }

  /** Persist in-memory PTC execution through the existing profile editor and Loader lifecycle.
   * @returns Completion after the shared runtime reload; already-persistent runtimes are left intact.
   */
  @Remote
  async enablePersistentPtc(): Promise<void> {
    if (this.ptcConfiguration().persistent) return
    const editor = this.ctx.get('configEditor')
    const entry = editor?.entries().find(entry => entry.options.id === 'ptc-runtime')
    if (editor === undefined || entry === undefined) throw new Error('PTC runtime has no editable profile entry')
    await editor.edit(entry, current => ({ ...current, ...resolvePersistentExecution(this.ctx.get('ptcRuntime')?.programFormat) }))
  }

  /**
   * Read current saved decisions without waiting for native discovery, system checks, or icons.
   * @returns Current grants, refusals, and durable-storage availability.
   */
  @Remote
  applications(): Promise<CuaApplicationState> { return this.policy.status() }

  /**
   * Inspect system privileges independently of application decisions and icons.
   * @returns Platform-tagged access observations and native process metadata.
   */
  @Remote
  async systemStatus(): Promise<CuaSystemPermissionState> {
    return systemPermissions.parse(await this.control('permissionStatus', {}))
  }

  /**
   * Load presentation icons separately from application decisions.
   * @returns Optional native PNG icons keyed by saved icon target or executable path; applications without either are skipped.
   */
  @Remote
  async applicationIcons(): Promise<Record<string, string>> {
    const state = await this.policy.status()
    const paths = [...new Set([...state.allowedApps, ...state.blockedApps]
      .flatMap(app => app.iconPath !== undefined ? [app.iconPath] : app.executablePath === undefined ? [] : [app.executablePath]))]
    return paths.length === 0 ? {} : z.record(z.string(), ApplicationIcon).parse(await this.control('applicationIcons', { paths }))
  }

  /**
   * Request the selected system privilege through the native provider.
   * @param permission macOS privilege to request.
   * @param locale Current Client language for provider-owned permission UI.
   * @returns Current permission observations; requesting does not establish consent.
   */
  @Remote
  async requestPermission(permission: CuaSystemPermission, locale: string): Promise<CuaSystemPermissionState> {
    return systemPermissions.parse(await this.control('requestPermission',
      this.permissionParameters('requestPermission', permission, locale)))
  }

  /**
   * Open the macOS privacy pane selected by the user.
   * @param permission Corresponding system privilege.
   * @param locale Current Client language for provider-owned recovery instructions.
   * @returns Completion after macOS accepted the open request.
   */
  @Remote
  async openSettings(permission: CuaSystemPermission, locale: string): Promise<void> {
    z.object({ opened: z.literal(true) }).parse(await this.control('openPermissionSettings',
      this.permissionParameters('openPermissionSettings', permission, locale)))
  }

  /**
   * Remove saved always-allow consent so future sessions ask again without interrupting active sessions.
   * @param id Application identity displayed on the permission page.
   * @returns Completion after the saved decision is removed.
   */
  @Remote
  revoke(id: CuaApplicationId): Promise<void> { return this.policy.revoke(id) }

  /**
   * Remove saved always-deny decisions and legacy session refusals so future selections ask again without interrupting active sessions.
   * @param id Refused application displayed on the permission page.
   * @returns Completion after clearing saved denials; no permission is granted and no action is replayed.
   */
  @Remote
  async retryApproval(id: CuaApplicationId): Promise<void> { await this.policy.retryApproval(id) }
}

/**
 * Install human-facing controls while keeping executor capabilities private to the provider.
 * @param ctx Provider context that owns decisions and operation lifetimes.
 * @param options Native transport and profile persistence.
 * @returns Consent selection, guarded dispatch, selected-application lookup, and task cleanup capabilities.
 */
export function installCuaAccess(ctx: Context, options: ControlOptions): Pick<ApplicationAccess, 'select' | 'run' | 'readCached' | 'selectedApplication' | 'forget' | 'dispose'> {
  const policy = new ApplicationAccess(ctx, options)
  const lifetime = new AbortController()
  let client: NativeClient | undefined
  let tail: Promise<unknown> = Promise.resolve()
  const control: Control = (method, params) => {
    lifetime.signal.throwIfAborted()
    const perform = async () => {
      lifetime.signal.throwIfAborted()
      if (client?.disposed) {
        const previous = client
        try { await previous.dispose() } finally { client = undefined }
      }
      lifetime.signal.throwIfAborted()
      if (!client || client.disposed) client = new NativeClient(ctx, options.native, options.createChannel)
      const current = client
      return current.request(method, params, lifetime.signal).finally(() => {
        if (current.cleanupSettled) client = undefined
      })
    }
    const operation = tail.then(perform, perform)
    tail = operation
    return operation
  }
  const dispose = ctx.effect(() => async () => {
    lifetime.abort()
    await Promise.allSettled([policy.dispose(), tail])
    await client?.dispose()
  }, 'cua-access.dispose')
  new CuaAccess(ctx, policy, control, options.permissionParameters, options.systemInputBlocked, options.systemInputEntry)
  return { select: policy.select.bind(policy), run: policy.run.bind(policy), readCached: policy.readCached.bind(policy),
    selectedApplication: policy.selectedApplication.bind(policy), forget: policy.forget.bind(policy), dispose }
}
