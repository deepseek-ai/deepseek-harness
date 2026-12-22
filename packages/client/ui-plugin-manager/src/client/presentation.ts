/** Display labels and toast sentences for global plugin management. */

import { EXPERIMENTAL_BUNDLES } from '@deepseek-ai/dsh-official-bundles'
import type { ManagementError, Registry, RestartReason } from '@deepseek-ai/dsh-api-remotes/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { PluginManagerLocaleKey } from './locales.ts'
import type { FailedAction, ManagerNotice, PackageRow, PackageView, PluginManagerFace } from './manager-store.ts'

/** The translate seat of the manager's dictionary. */
export type Translate = PropsLocale<'pluginManager'>['t']

/** The registries with a name of their own, by host. */
const REGISTRY_COPY = new Map<string, PluginManagerLocaleKey>([
  ['registry.npmmirror.com', 'registryNpmmirror'],
])

/** npm's own registry, which reads by name rather than by host. */
const OFFICIAL_NPM_HOST = 'registry.npmjs.org'

/**
 * What a registry reads as: npm's own by its name, a known mirror by its name, any other registry by its host;
 * and the host each names, for where the name alone would leave it unsaid. The registry pnpm's own configuration
 * names reads by the registry it names, so the label never claims npm's own for another one.
 * @param registry - the registry, null for the one pnpm's own configuration names.
 * @param t - the manager's translate seat.
 * @param resolved - the URL pnpm's own configuration names, null while the Host could not read it.
 * @returns the name and the host.
 */
export function registryText(registry: Registry, t: Translate, resolved: string | null): { name: string; host: string } {
  const url = registry ?? resolved
  // A configuration the Host could not read names no registry: the entry keeps the neutral default name.
  if (url === null) return { name: t('registryDefault'), host: OFFICIAL_NPM_HOST }
  const host = registryHost(url)
  const key = host === OFFICIAL_NPM_HOST ? 'registryOfficial' : REGISTRY_COPY.get(host)
  return { name: key === undefined ? host : t(key), host }
}

/** The host of a registry URL; the URL as written when it does not parse. */
function registryHost(registry: string): string {
  try {
    return new URL(registry).host
  } catch {
    // The Host validated its own registries; a remembered one that no longer parses is shown as written.
    return registry
  }
}

/** Display names for the Node platform ids and `wsl` that bundle metadata declares; other ids render verbatim. */
const PLATFORM_KEYS = new Map<string, PluginManagerLocaleKey>([
  ['darwin', 'platformDarwin'],
  ['win32', 'platformWin32'],
  ['linux', 'platformLinux'],
  ['wsl', 'platformWsl'],
])

function platformList(platforms: readonly string[], t: Translate): string {
  const labels = platforms.map((name) => {
    const key = PLATFORM_KEYS.get(name)
    return key === undefined ? name : t(key)
  })
  if (labels.length === 1) return labels.join('')
  return `${labels.slice(0, -1).join(t('platformListSeparator'))}${t('platformListLastSeparator')}${labels.at(-1)}`
}

/** The sentence each of the Host's refusal codes reads as. */
const CODE_KEYS = {
  'management-required': 'reasonManagementRequired',
  'unaddressable': 'reasonUnaddressable',
  'unknown-plugin': 'reasonUnknownPlugin',
  'invalid-spec': 'reasonInvalidSpec',
  'already-installed': 'reasonAlreadyInstalled',
  'ambiguous-install': 'reasonAmbiguousInstall',
  'not-bundle': 'reasonNotBundle',
  'not-removable': 'reasonNotRemovable',
  'stop-profile': 'reasonStopProfile',
  'bundle-in-use': 'reasonBundleInUse',
  'stale-approval': 'reasonStaleApproval',
  'incompatible-version': 'reasonIncompatibleVersionUnnamed',
  'unsupported-platform': 'reasonUnsupportedPlatform',
  'unexpected-package': 'reasonUnexpectedPackage',
  'operation-error': 'reasonOperationError',
} satisfies Record<ManagementError['code'], PluginManagerLocaleKey>

/** Short failure messages for plugin actions. */
const FAILED_KEYS = {
  enable: 'failedEnable',
  disable: 'failedDisable',
  uninstall: 'failedUninstall',
  rowEnable: 'failedRowEnable',
  rowDisable: 'failedRowDisable',
} satisfies Record<FailedAction, PluginManagerLocaleKey>

/**
 * What a management error reads as: the code's sentence; for an incompatibility, one sentence per
 * package it names, then an installation remedy or removal advice when removal is available; for a platform refusal, the supported
 * platforms it names; or, for an operation error, the Host's diagnostic as it is.
 * @param error - the Host's error.
 * @param t - the manager's translate seat.
 * @param canUninstall - whether removal advice is applicable to an installed package.
 * @returns the sentence.
 */
export function managementText(error: ManagementError & {
  /** Set when the refused package is being installed rather than already installed; selects the incompatibility remedy. */
  readonly installing?: true
}, t: Translate, canUninstall = true): string {
  if (error.code === 'incompatible-version') {
    const named = error.incompatible ?? []
    const sentences = named.length === 0
      ? [t('reasonIncompatibleVersionUnnamed')]
      : named.map(plugin => t('reasonIncompatibleVersion', {
        plugin: `${plugin.name}@${plugin.version}`, runtime: plugin.runtimeVersion,
        requirements: Object.entries(plugin.requirements).map(([name, range]) => `${name} ${range}`).join(', '),
      }))
    const remedy = error.installing ? 'reasonIncompatibleInstall' : canUninstall ? 'reasonIncompatibleInstalled' : undefined
    return [...sentences, ...remedy === undefined ? [] : [t(remedy)]].join(t('sentenceSeparator'))
  }
  if (error.code === 'unsupported-platform') {
    const platforms = error.platforms ?? []
    return platforms.length === 0
      ? t('reasonUnsupportedPlatform')
      : t('reasonUnsupportedPlatformList', { platforms: platformList(platforms, t) })
  }
  if (error.code !== 'operation-error') return t(CODE_KEYS[error.code])
  return error.diagnostic === undefined || error.diagnostic === '' ? t('reasonOperationError') : error.diagnostic
}

/**
 * Compact a package name to what a person calls it.
 * @param name - the package name.
 * @returns the unscoped name without the harness prefixes.
 */
export function shortName(name: string): string {
  const unscoped = name.startsWith('@') ? name.slice(name.indexOf('/') + 1) : name
  return unscoped.replace(/^dsh-(?:host-|client-)?/, '')
}

/**
 * Resolve installed package metadata without changing its technical identity.
 * @param pkg - package identity and local metadata.
 * @param resolveText - current-locale package text resolver.
 * @returns localized copy with a technical-name fallback and the independent beta status.
 */
export function packageText(
  pkg: Pick<PackageView, 'name' | 'meta'>, resolveText: PluginManagerFace['resolveText'],
): { title: string; description: string | undefined; beta: boolean } {
  return {
    title: pkg.meta?.title === undefined ? pkg.name : resolveText(pkg.meta.title),
    description: pkg.meta?.description === undefined ? undefined : resolveText(pkg.meta.description) || undefined,
    beta: EXPERIMENTAL_BUNDLES.has(pkg.name),
  }
}

/**
 * Resolve a bundle row's plugin metadata, using its full module specifier as the final title fallback.
 * @param row - row identity and local metadata.
 * @param resolveText - current-locale package text resolver.
 * @returns the row's display title and optional description.
 */
export function rowText(
  row: Pick<PackageRow, 'moduleName' | 'meta'>, resolveText: PluginManagerFace['resolveText'],
): { title: string; description: string | undefined } {
  return {
    title: row.meta?.title === undefined ? row.moduleName : resolveText(row.meta.title),
    description: row.meta?.description === undefined ? undefined : resolveText(row.meta.description) || undefined,
  }
}

/** The sentence naming why a change waits for a restart. */
const RESTART_REASON_KEYS = {
  'no-hmr': 'restartReasonNoHmr',
  'package-moved': 'restartReasonPackageMoved',
  'host-module': 'restartReasonHostModule',
  'unmanaged-plugin': 'restartReasonUnmanagedPlugin',
  'module-comparison': 'restartReasonModuleComparison',
} satisfies Record<RestartReason, PluginManagerLocaleKey>

/**
 * A restart prompt with its reason.
 * @param key - the prompt's sentence, which takes the reason as `{reason}`.
 * @param reason - why the change waits for a restart.
 * @param t - the manager's translate seat.
 * @returns the prompt.
 */
export function restartText(key: 'restartNotice' | 'installDoneRestart', reason: RestartReason | undefined, t: Translate): string {
  // A Host that names no reason still asks for the restart.
  return t(key, { reason: reason === undefined ? '' : t(RESTART_REASON_KEYS[reason]) }).trimEnd()
}

/**
 * The sentence one notice shows.
 * @param notice - the last action's outcome.
 * @param t - the manager's translate seat.
 * @returns the sentence.
 */
export function noticeText(notice: ManagerNotice, t: Translate): string {
  switch (notice.kind) {
    case 'restart': return restartText('restartNotice', notice.reason, t)
    case 'overridden': return t('overriddenNotice', { name: notice.packageName })
    case 'cancelled': return t('installCancelled')
    case 'refresh-failed': return t('refreshError')
    case 'install': return t(({
      done: 'installBackgroundDone', failed: 'installBackgroundFailed',
      unconfirmed: 'installBackgroundUnconfirmed', applying: 'installBackgroundApplying', unknown: 'installBackgroundUnknown',
    } as const)[notice.outcome])
    case 'failed': {
      const action = t(FAILED_KEYS[notice.action])
      if (notice.error?.code === 'unsupported-platform' && notice.error.platforms?.length) {
        const reason = t('toastSupportedPlatforms', { platforms: platformList(notice.error.platforms, t) })
        return t('failedWithReason', { action, reason })
      }
      return notice.error === undefined || notice.error.code === 'operation-error'
        ? action
        : t('failedWithReason', { action, reason: managementText(notice.error, t) })
    }
  }
}
