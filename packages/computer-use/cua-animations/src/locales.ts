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
    automating: 'DeepSeek Harness is operating',
    automatingShort: 'DSH operating',
    paused: 'DeepSeek Harness is paused',
    pausedShort: 'DSH paused',
  },
  zh: {
    automating: 'DeepSeek Harness 正在操作',
    automatingShort: 'DSH 操作中',
    paused: 'DeepSeek Harness 已暂停',
    pausedShort: 'DSH 已暂停',
  },
  ja: {
    automating: 'DeepSeek Harness が操作中です',
    automatingShort: 'DSH 操作中',
    paused: 'DeepSeek Harness は一時停止中です',
    pausedShort: 'DSH 一時停止中',
  },
  es: {
    automating: 'DeepSeek Harness está operando',
    automatingShort: 'DSH operando',
    paused: 'DeepSeek Harness está en pausa',
    pausedShort: 'DSH en pausa',
  },
  fr: {
    automating: 'DeepSeek Harness opère',
    automatingShort: 'DSH opère',
    paused: 'DeepSeek Harness est en pause',
    pausedShort: 'DSH en pause',
  },
  de: {
    automating: 'DeepSeek Harness steuert',
    automatingShort: 'DSH steuert',
    paused: 'DeepSeek Harness ist pausiert',
    pausedShort: 'DSH pausiert',
  },
  ru: {
    automating: 'DeepSeek Harness управляет',
    automatingShort: 'DSH управляет',
    paused: 'DeepSeek Harness приостановлен',
    pausedShort: 'DSH на паузе',
  },
  pt: {
    automating: 'DeepSeek Harness está operando',
    automatingShort: 'DSH operando',
    paused: 'DeepSeek Harness está pausado',
    pausedShort: 'DSH pausado',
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
