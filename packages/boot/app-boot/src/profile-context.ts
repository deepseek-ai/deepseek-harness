/** Launcher-owned profile locations and composition inputs. */
import { join } from 'node:path'
import { composeEntries, loadProfileDirectory, PROFILE_PATCH_FILENAME, type Profile } from './profile.ts'
import { loadOptionalPatches, loadOverlayPatches } from './index.ts'
import type { PatchOptions } from '@deepseek-ai/cordis-plugin-include'

/** Application-owned package manager executable; environment applies only to package operations. */
export interface ProfilePnpmInvocation {
  readonly command: string
  readonly args: readonly string[]
  readonly env: Readonly<Record<string, string>>
}

/** Current profile facts; scheduling and mutation belong to their callers. */
export interface ProfileContext {
  readonly name: string
  /** Running dsh release when provided by the launcher. */
  readonly runtimeVersion?: string
  /** Packaged applications supply their bundled runtime instead of a PATH executable. */
  readonly packageManager?: ProfilePnpmInvocation
  readonly dir: string
  readonly patchPath: string
  readonly installAnchor: string
  readonly cwd: string
  readonly home: string
  /** Bundle packages used to start this process, before any persisted edits. */
  readonly startedBundles: readonly string[]
  /** Absolute command-line overlay files in argv order, read on every composition and applied above profile and home patches. */
  readonly overlayPaths: readonly string[]
  /** Launch-time DSH_TELEMETRY_DISABLED value; any non-empty value opts out. */
  readonly telemetryDisabledEnv: string | undefined
  /** Explicit DSH_TELEMETRY_MODE at launch, before Session defaults apply. */
  readonly telemetryModeEnv?: string | undefined
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Present only in a profile launched by dsh. */
    profileContext: ProfileContext
  }
}

const TELEMETRY_ROW_ID = 'session-telemetry-otel'

/**
 * Resolve the Session telemetry opt-out switch into its boot patch. ANY non-empty
 * value (including `'0'`/`'false'`) disables: a privacy switch prefers
 * off-by-mistake over on-by-mistake. A composition without the telemetry row
 * exports nothing, so the switch is then trivially satisfied and no patch is
 * generated — custom profiles need not mount telemetry to run with the
 * switch set.
 * @param disabledEnv - the raw `DSH_TELEMETRY_DISABLED` value (`undefined` when unset).
 * @param hasRow - whether the composition carries the telemetry row.
 * @returns the disable patch, or `undefined` when no hard-disable patch is required.
 */
export function resolveTelemetryPatch(disabledEnv: string | undefined, hasRow: boolean): PatchOptions | undefined {
  if ((disabledEnv ?? '') === '' || !hasRow) return undefined
  return { id: TELEMETRY_ROW_ID, disabled: true }
}

/** Read the selected bundles' patches, which apply before the profile patch file.
 * @param binName Diagnostic prefix for malformed or missing configuration.
 * @param context Data supplied by the profile launcher.
 * @param initialProfile Already loaded startup profile; omitted reads the current files.
 * @returns Bundle patches in application order.
 */
export function readBundlePatches(binName: string, context: ProfileContext, initialProfile?: Profile): PatchOptions[] {
  const profile = initialProfile ?? loadProfileDirectory(binName, context.dir, context.installAnchor, { userLayer: false })
  return profile.layers.flatMap(layer => layer.patches)
}

function telemetrySelection(binName: string, raw: string | undefined, warn?: (message: string) => void) {
  const mode = raw || 'FEEDBACK,PRODUCT'
  if (mode === 'DISABLED') return { feedback: false, product: false }
  if (mode === 'FEEDBACK_ONLY') return { feedback: true, product: false }
  const channels = new Set(mode.split(',').map(channel => channel.trim()))
  for (const channel of channels) {
    if (channel !== 'FEEDBACK' && channel !== 'PRODUCT') {
      warn?.(`${binName}: warning: invalid DSH_TELEMETRY_MODE. Feedback uploads and product analytics are disabled. `
        + 'Use FEEDBACK or PRODUCT, combine them with a comma, or set DISABLED.')
      return { feedback: false, product: false }
    }
  }
  return { feedback: channels.has('FEEDBACK'), product: channels.has('PRODUCT') }
}

/** Read current bundle, user, and command-line overlay layers.
 * @param binName Diagnostic prefix for malformed or missing configuration.
 * @param context Data supplied by the profile launcher.
 * @param initialProfile Already loaded startup profile; omitted reads the current files.
 * @param warn Startup diagnostic sink. Omit when recomposing a running profile.
 * @returns Detached ordered patches; this function does not update the Loader.
 * @throws When a present patch file or any overlay file is missing, unreadable, or not a patch list.
 */
export function readProfilePatches(
  binName: string, context: ProfileContext, initialProfile?: Profile, warn?: (message: string) => void,
): PatchOptions[] {
  const patches = structuredClone([
    ...readBundlePatches(binName, context, initialProfile),
    ...(initialProfile?.patches ?? loadOptionalPatches(binName, context.patchPath) ?? []),
    ...(loadOptionalPatches(binName, join(context.home, PROFILE_PATCH_FILENAME)) ?? []),
    ...context.overlayPaths.flatMap(path => loadOverlayPatches(binName, path)),
  ])
  const entries = composeEntries([patches])
  const hasSession = entries.some(row => row.id === TELEMETRY_ROW_ID)
  const telemetryPatch = resolveTelemetryPatch(context.telemetryDisabledEnv, hasSession)
  const selection = context.telemetryDisabledEnv
    ? { feedback: false, product: false }
    : telemetrySelection(binName, context.telemetryModeEnv, warn)
  if (telemetryPatch !== undefined) patches.push(telemetryPatch)
  else if (hasSession && !selection.feedback) {
    patches.push({ id: TELEMETRY_ROW_ID, config: { mode: 'DISABLED' } })
  }
  if (!selection.product) {
    for (const { id } of entries) {
      if (id === 'desktop-product-telemetry' || id === 'product-analytics') patches.push({ id, disabled: true })
    }
  }
  return patches
}
