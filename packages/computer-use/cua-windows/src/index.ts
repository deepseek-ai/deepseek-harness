/** Windows C# provider for the shared Computer Use application and window API. */
import { existsSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import { CuaConfig, installCua, type CuaStartupCapabilities } from '@deepseek-ai/dsh-cua'
import { CuaConfigFields } from '@deepseek-ai/dsh-cua/config'
import { appCastExecutablePath, resolveNativeExecutable, nativeHostArchitecture, type NativeArchitecture } from './native-build.ts'
import { WindowsNativeRuntime } from './native-runtime.ts'
import { windowsGuidance } from './guidance.ts'
import { InputGapConfig } from './input-gap.ts'
import { watchWindowActivity } from './recent-activity.ts'
import { windowsHost, prepareWsl, retainWslHelper } from './windows-host.ts'

const CAPABILITIES: CuaStartupCapabilities = {
  platform: 'windows',
  methods: [
    'getCapabilities', 'listApps', 'findApps', 'getApp', 'launchApp', 'activate', 'show', 'listWindows', 'getState',
    'listActions', 'getActionSchema', 'performAction', 'invoke', 'mouseMove', 'toggleMouse', 'click', 'setValue', 'selectText',
    'typeText', 'paste', 'pressKey', 'sendKeyEvent', 'scroll', 'drag', 'screenshot',
  ],
  appLevelAccessibility: false,
  systemInput: true,
  keyboard: ['window'],
  browser: false,
  coordinateSpace: 'screenshot-pixels',
}

/** Loader identity of the Windows provider. */
export const name = 'cua-windows'
/** Services required by shared CUA execution and the helper connection. */
export const inject = ['computerUse', 'tools', 'systemPrompt', 'subprocess', 'agents']

/** Windows native waiting policy, alongside shared CUA resource limits. */
export interface Config extends CuaConfig {
  /** Per-action quiet interval, wait budget and input events checked before desktop dispatch. */
  inputGap: ReturnType<typeof InputGapConfig>
  /** Window watch duration after a successful read or dispatch, in milliseconds. 'off' retains pre-dispatch input protection. */
  recentActivityWindowMs: number | 'off'
  /** Windows PowerShell executable used to query WSL interoperation and the Windows architecture. */
  windowsPowerShellPath: string
  /** Milliseconds between application readiness, activation and clipboard release checks. */
  pollIntervalMs: number
  /** Polling budget in milliseconds for window restoration and foreground confirmation. Defaults to 2000. */
  activationWaitMs?: number
  /** Maximum distinct UIA notifications per diff read. The Windows helper defaults to 50. */
  maxDiffNotifications?: number
}

/** Validate platform configuration before locating and launching the helper. */
export const Config = Schema.object({
  ...CuaConfigFields,
  inputGap: InputGapConfig,
  timeoutMs: CuaConfigFields.timeoutMs.default(60_000),
  connectTimeoutMs: CuaConfigFields.connectTimeoutMs.default(600_000),
  screenshotTimeoutMs: CuaConfigFields.screenshotTimeoutMs.default(60_000),
  axTimeoutMs: CuaConfigFields.axTimeoutMs.default(60_000),
  // Currently unused on Windows: paste does not wait for clipboard consumption.
  pasteReadTimeoutMs: CuaConfigFields.pasteReadTimeoutMs.default(60_000),
  graceMs: CuaConfigFields.graceMs.default(60_000),
  recentActivityWindowMs: Schema.union([Schema.const('off'), Schema.number().step(1).min(1).max(2 ** 31 - 1)]).default(30_000),
  windowsPowerShellPath: Schema.string().min(1).default('powershell.exe'),
  pollIntervalMs: Schema.number().step(1).min(1).max(2 ** 31 - 1).default(25),
  activationWaitMs: Schema.number().step(1).min(1).max(2 ** 31 - 1),
  maxDiffNotifications: Schema.number().step(1).min(1).max(2 ** 31 - 1),
  textEventIntervalMs: CuaConfigFields.textEventIntervalMs.default(0),
  maxRequestBytes: CuaConfigFields.maxRequestBytes.max(2 ** 31 - 1),
  maxResponseBytes: CuaConfigFields.maxResponseBytes.max(2 ** 31 - 1),
  maxClipboardBytes: CuaConfigFields.maxClipboardBytes.max(2 ** 31 - 1),
}) satisfies Schema<Record<string, unknown>, Config>

/**
 * Resolve the Windows helper and install the shared authorized operation pipeline.
 * On native Windows, expose the bundled capture helper when present, independently of the CUA helper override.
 * @param ctx - Owning provider context.
 * @param config - Validated helper override, operation bounds, and application grants.
 * @returns Completion after registration, or without a provider if the build skipped the helper.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  const host = windowsHost()
  if (config.helperPath !== undefined && !isAbsolute(config.helperPath)) throw new Error('Windows CUA helperPath must be absolute')
  const packageRoot = resolve(fileURLToPath(new URL('..', import.meta.url)))
  const locate = (architecture: NativeArchitecture) => resolveNativeExecutable({
    packageRoot, architecture, logger: ctx.logger,
  })
  let helperPath = config.helperPath
  if (host === 'wsl') {
    const controller = new AbortController()
    const prepare = async () => {
      const wsl = await prepareWsl({ subprocess: ctx.subprocess, signal: controller.signal,
        timeoutMs: config.timeoutMs, graceMs: config.graceMs, powershellPath: config.windowsPowerShellPath })
      const executable = config.helperPath ?? await locate(wsl.architecture)
      if (executable === undefined) return undefined
      return retainWslHelper(executable, wsl.cacheDirectory, controller.signal)
    }
    const prepared = prepare()
    ctx.effect(() => async () => {
      controller.abort()
      // Activation owns preparation failures; disposal joins the same operation.
      await prepared.catch(() => {})
    }, 'cua-windows.wsl-preparation')
    helperPath = await prepared
    controller.signal.throwIfAborted()
  } else if (helperPath === undefined) {
    helperPath = await locate(nativeHostArchitecture(process.platform, process.arch))
    ctx.fiber.assertLive()
  }
  if (helperPath === undefined) return
  if (host === 'windows' && (process.arch === 'x64' || process.arch === 'arm64')) {
    const candidate = appCastExecutablePath(packageRoot, process.arch)
    if (existsSync(candidate)) ctx.provide('cuaAppCastHelperPath', candidate)
  }
  const runtime = new WindowsNativeRuntime(ctx, config.pollIntervalMs, host === 'wsl' ? 'stdio' : 'pipe')
  installCua(ctx, config, {
    helperPath,
    ...config.recentActivityWindowMs === 'off'
      ? { createChannel: (_owner, native) => runtime.connect({ ...native, inputGap: config.inputGap,
        recentActivityWindowMs: 'off', maxDiffNotifications: config.maxDiffNotifications, activationWaitMs: config.activationWaitMs }) }
      : watchWindowActivity(ctx, config, runtime),
    getGuidance: (_kind, systemInput) => windowsGuidance(systemInput, config.inputGap, config.recentActivityWindowMs !== 'off'),
    capabilities: CAPABILITIES,
    disposeNative: () => runtime.dispose(), heldInputState: true,
    permissionParameters: (_method, permission) => ({ permission }),
  })
}
