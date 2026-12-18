/**
 * Localized copy for the Computer Use window border hint pill across the eight
 * baseline DeepSeek Harness locales.
 *
 * @module @deepseek-ai/dsh-cua-animations/locales
 */

/** Localized status strings displayed in the bottom-rim window hint pill. */
export interface HintCopy {
  /** Default text shown while an agent actively keeps the window border lit. */
  readonly automating: string
  /** Compact text shown on narrower windows while an agent actively keeps the window border lit. */
  readonly automatingShort: string
  /** Unified text shown while an agent is blocked on a mid-turn wait (`agent/paused`). */
  readonly paused: string
  /** Compact text shown on narrower windows while an agent is blocked on a mid-turn wait (`agent/paused`). */
  readonly pausedShort: string
}

/** Supported baseline locale identifiers for the window hint pill. */
export type HintLocale = 'en' | 'zh' | 'ja' | 'es' | 'fr' | 'de' | 'ru' | 'pt'

/** Default English hint copy used when no locale preference or matching system locale applies. */
export const DEFAULT_HINT_LOCALE: HintLocale = 'en'

/** Complete hint copy catalog keyed by primary BCP 47 language subtag. */
export const HINT_COPY: Readonly<Record<HintLocale, HintCopy>> = {
  en: {
    automating: 'DeepSeek Harness is automating on this app',
    automatingShort: 'Automating',
    paused: 'DeepSeek Harness is paused',
    pausedShort: 'Paused',
  },
  zh: {
    automating: 'DeepSeek Harness 正在操作此应用',
    automatingShort: '正在操作',
    paused: 'DeepSeek Harness 已暂停',
    pausedShort: '已暂停',
  },
  ja: {
    automating: 'DeepSeek Harness がこのアプリを操作中です',
    automatingShort: '操作中',
    paused: 'DeepSeek Harness は一時停止中です',
    pausedShort: '一時停止中',
  },
  es: {
    automating: 'DeepSeek Harness está automatizando esta aplicación',
    automatingShort: 'Automatizando',
    paused: 'DeepSeek Harness está en pausa',
    pausedShort: 'En pausa',
  },
  fr: {
    automating: 'DeepSeek Harness automatise cette application',
    automatingShort: 'Automatisation',
    paused: 'DeepSeek Harness est en pause',
    pausedShort: 'En pause',
  },
  de: {
    automating: 'DeepSeek Harness steuert diese App',
    automatingShort: 'Automatisiert',
    paused: 'DeepSeek Harness ist pausiert',
    pausedShort: 'Pausiert',
  },
  ru: {
    automating: 'DeepSeek Harness управляет этим приложением',
    automatingShort: 'Управление',
    paused: 'DeepSeek Harness приостановлен',
    pausedShort: 'Пауза',
  },
  pt: {
    automating: 'DeepSeek Harness está automatizando este aplicativo',
    automatingShort: 'Automatizando',
    paused: 'DeepSeek Harness está pausado',
    pausedShort: 'Pausado',
  },
}

/**
 * Resolve a BCP 47 language tag (such as `zh-CN` or `en-US`) to its matching
 * supported {@link HintLocale}, falling back to `'en'` when unsupported.
 * @param tag - Candidate BCP 47 language tag, or `undefined`.
 * @returns The matched baseline locale id.
 */
export function resolveHintLocale(tag: string | undefined): HintLocale {
  if (tag === undefined) return DEFAULT_HINT_LOCALE
  const primary = tag.trim().toLowerCase().split(/[-_]/u)[0]
  if (primary !== undefined && Object.hasOwn(HINT_COPY, primary)) {
    return primary as HintLocale
  }
  return DEFAULT_HINT_LOCALE
}
