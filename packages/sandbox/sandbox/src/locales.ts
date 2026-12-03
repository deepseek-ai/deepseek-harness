/** Locale-owned sandbox approval text; audit inputs remain verbatim. */

import type { EscalationEnvironment } from './escalation.ts'

/** English escalation messages. */
export const en = {
  escalation: (mode: string, justification: string): string => `Allow this operation with ${mode} permissions: ${justification}`,
  escalationIn: (mode: string, host: string, directory: string, justification: string): string =>
    `Allow this operation on ${host} in ${directory} with ${mode} permissions: ${justification}`,
}

/** Chinese escalation messages. */
export const zh = {
  escalation: (mode: string, justification: string): string => `允许本次操作使用 ${mode} 权限：${justification}`,
  escalationIn: (mode: string, host: string, directory: string, justification: string): string =>
    `允许本次操作在 ${host} 的 ${directory} 中使用 ${mode} 权限：${justification}`,
} satisfies typeof en

/** Japanese escalation messages. */
export const ja = {
  escalation: (mode: string, justification: string): string => `${mode} 権限でこの操作を許可します：${justification}`,
  escalationIn: (mode: string, host: string, directory: string, justification: string): string =>
    `${mode} 権限で ${host} の ${directory} におけるこの操作を許可します：${justification}`,
} satisfies typeof en

/** Spanish dictionary, checked against the English keys. */
export const es = {
  escalation: (mode: string, justification: string): string => `Permitir esta operación con permisos ${mode}: ${justification}`,
  escalationIn: (mode: string, host: string, directory: string, justification: string): string =>
    `Permitir esta operación en ${host} dentro de ${directory} con permisos ${mode}: ${justification}`,
} satisfies typeof en

/** French dictionary, checked against the English keys. */
export const fr = {
  escalation: (mode: string, justification: string): string => `Autoriser cette opération avec les permissions ${mode} : ${justification}`,
  escalationIn: (mode: string, host: string, directory: string, justification: string): string =>
    `Autoriser cette opération sur ${host} dans ${directory} avec les permissions ${mode} : ${justification}`,
} satisfies typeof en

/** German dictionary, checked against the English keys. */
export const de = {
  escalation: (mode: string, justification: string): string => `Diesen Vorgang mit ${mode}-Berechtigungen zulassen: ${justification}`,
  escalationIn: (mode: string, host: string, directory: string, justification: string): string =>
    `Diesen Vorgang auf ${host} in ${directory} mit ${mode}-Berechtigungen zulassen: ${justification}`,
} satisfies typeof en

/** Russian dictionary, checked against the English keys. */
export const ru = {
  escalation: (mode: string, justification: string): string => `Разрешить эту операцию с правами ${mode}: ${justification}`,
  escalationIn: (mode: string, host: string, directory: string, justification: string): string =>
    `Разрешить эту операцию на ${host} в ${directory} с правами ${mode}: ${justification}`,
} satisfies typeof en

/** Portuguese dictionary, checked against the English keys. */
export const pt = {
  escalation: (mode: string, justification: string): string => `Permitir esta operação com permissões ${mode}: ${justification}`,
  escalationIn: (mode: string, host: string, directory: string, justification: string): string =>
    `Permitir esta operação em ${host} dentro de ${directory} com permissões ${mode}: ${justification}`,
} satisfies typeof en

/**
 * Build translations for the existing Client localized-text resolver.
 * @param mode - requested sandbox mode.
 * @param justification - raw model justification, preserved in every translation.
 * @param environment - the execution environment the call runs in, named in every translation; absent for this host.
 * @returns localized approval text.
 */
export function escalationDisplayReason(
  mode: string, justification: string, environment?: EscalationEnvironment,
): Record<'en' | 'zh' | 'ja' | 'es' | 'fr' | 'de' | 'ru' | 'pt', string> {
  const text = (locale: typeof en): string => environment === undefined
    ? locale.escalation(mode, justification)
    : locale.escalationIn(mode, environment.name, environment.directory, justification)
  return { en: text(en), zh: text(zh), ja: text(ja), es: text(es), fr: text(fr), de: text(de), ru: text(ru), pt: text(pt) }
}
