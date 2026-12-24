/** macOS native CUA provider using the shared application and window API. */
import { isAbsolute, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import { installCua, type CuaConfig, type CuaStartupCapabilities } from '@deepseek-ai/dsh-cua'
import { CuaConfigFields } from '@deepseek-ai/dsh-cua/config'
import { createPermissionParameters } from './permission-guide.ts'
import { nativeHostArchitecture, resolveNativeExecutable, type SourceSigning } from './native-build.ts'
import { createSharedNativeChannel } from './shared-native.ts'
import { createCompanionLauncher } from './companions.ts'
import type { NativeChannelFactory } from '@deepseek-ai/dsh-cua/native-client'
import { watchWindowActivity } from './recent-activity.ts'
import { AX_TRAVERSAL_MAX } from './ax-limits.ts'
import { InputGapConfig } from './input-gap.ts'
import { macosGuidance } from './guidance.ts'
export { GUIDANCE } from './guidance.ts'

const CAPABILITIES: CuaStartupCapabilities = {
  platform: 'macos', systemInput: true,
  methods: [
    'activate', 'click', 'drag', 'findApps', 'getActionSchema', 'getApp', 'getCapabilities', 'getState', 'invoke', 'launchApp',
    'listActions', 'listApps', 'listWindows', 'mouseMove', 'paste', 'performAction', 'pressKey', 'screenshot', 'scroll',
    'selectText', 'sendKeyEvent', 'setValue', 'show', 'toggleMouse', 'typeText',
  ],
  appLevelAccessibility: true,
  keyboard: ['app'],
  browser: false,
  coordinateSpace: 'screenshot-pixels',
}

/** Loader plugin identity. */
export const name = 'cua-macos'
/** Services required by the shared CUA executor and the native launcher. */
export const inject = ['computerUse', 'tools', 'systemPrompt', 'subprocess', 'agents']
interface InputGap {
  /** Required idle time and recheck interval, in milliseconds. */
  quietForMs: number
  /** Maximum time to wait before dispatch, in milliseconds. */
  maxWaitMs: number
  /** Input events that restart the idle interval. */
  events: 'keyboard' | 'all'
}

/** Helper selection, operation bounds, and profile-local application grants. */
export interface Config extends CuaConfig {
  /** Window watch lifetime in milliseconds after each use. The literal "off" disables watches for this connection. */
  recentActivityWindowMs: number | 'off'
  /** Desktop input checked before dispatching each foreground action. */
  inputGap: {
    /** Before showing an application or window. */
    show: InputGap
    /** Before bringing an application to the foreground. */
    activate: InputGap
    /** Before dispatching system keyboard or pointer input. */
    useSystemInput: InputGap
  }
  /** Interval in milliseconds between permission and position checks while the native guide is open. */
  permissionPollIntervalMs: number
  /** Retained for existing profiles. Only the build environment selects the signing identity. */
  sourceSigning: SourceSigning
}
/** Validate shared operation bounds and macOS interaction settings. */
export const Config = Schema.object({
  ...CuaConfigFields,
  recentActivityWindowMs: Schema.union([Schema.const('off'), Schema.number().step(1).min(1).max(2 ** 31 - 1)]).default(30_000),
  inputGap: InputGapConfig,
  maxElements: CuaConfigFields.maxElements.max(AX_TRAVERSAL_MAX.maxElements).default(5000),
  maxDepth: CuaConfigFields.maxDepth.max(AX_TRAVERSAL_MAX.maxDepth).default(50),
  permissionPollIntervalMs: Schema.number().step(1).min(100).max(2 ** 31 - 1).default(1000),
  sourceSigning: Schema.union([
    Schema.const('ad-hoc'),
    Schema.object({
      identity: Schema.string().pattern(/^[^-\s]/).required(),
      keychain: Schema.string().pattern(/^\/.+/).required(),
    }),
  ]).default('ad-hoc'),
}) satisfies Schema<Record<string, unknown>, Config>


/**
 * Mount logged native operations with separate Agent connections to the shared helper.
 * @param ctx - Host context with computer-use, subprocess and tool services.
 * @param config - Validated helper selection and operation bounds.
 * @returns Completion after registration, or without a provider if the build skipped the helper.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  let helperPath = config.helperPath
  if (helperPath !== undefined) {
    if (!isAbsolute(helperPath)) throw new Error('macOS CUA helperPath must be absolute')
  } else {
    helperPath = await resolveNativeExecutable({
      packageRoot: resolve(fileURLToPath(new URL('..', import.meta.url))),
      architecture: nativeHostArchitecture(process.platform, process.arch), logger: ctx.logger,
    })
    ctx.fiber.assertActive()
    if (helperPath === undefined) return
  }
  const createChannel: NativeChannelFactory = (owner, native) => createSharedNativeChannel(owner, native, config)
  const backend = { ...config.recentActivityWindowMs === 'off' ? { createChannel } : watchWindowActivity(ctx, config),
    heldInputState: true,
    getGuidance: (kind: 'raw' | 'standalone', systemInput: boolean) => macosGuidance(kind, config.recentActivityWindowMs !== 'off', systemInput, config.inputGap), capabilities: CAPABILITIES,
    acceptsPidSelector: true, permissionParameters: createPermissionParameters(config.permissionPollIntervalMs) }
  const native = installCua(ctx, config, { helperPath, ...backend })
  // The helper application owns the Screen Recording grant; a companion it starts captures under that grant.
  const companions = createCompanionLauncher(ctx, native, createChannel, ctx.logger)
  ctx.provide('cuaCompanionLauncher', companions)
  ctx.effect(() => () => companions.dispose(), 'cua-macos.companions')
}
