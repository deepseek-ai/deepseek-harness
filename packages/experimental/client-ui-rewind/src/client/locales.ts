/** Localized retract action copy. */
export const NS = 'rewind'

/** Chinese retract copy. */
export const zh = {
  'action': '撤回并从此处重来（这条消息及之后的内容归档）',
  'failed': '无法撤回这条消息',
}

/** English retract copy. */
export const en: Record<keyof typeof zh, string> = {
  'action': 'Retract and redo from here (archives this message and what follows)',
  'failed': 'Could not retract this message',
}

/** Japanese retract copy. */
export const ja: Record<keyof typeof zh, string> = {
  'action': '取り消してここからやり直す（このメッセージ以降をアーカイブします）',
  'failed': 'このメッセージを取り消せませんでした',
}

/** Spanish retract copy. */
export const es: Record<keyof typeof zh, string> = {
  'action': 'Retirar y rehacer desde aquí (archiva este mensaje y lo que sigue)',
  'failed': 'No se pudo retirar este mensaje',
}

/** French retract copy. */
export const fr: Record<keyof typeof zh, string> = {
  'action': "Retirer et refaire à partir d'ici (archive ce message et la suite)",
  'failed': 'Impossible de retirer ce message',
}

/** German retract copy. */
export const de: Record<keyof typeof zh, string> = {
  'action': 'Zurückziehen und ab hier neu beginnen (archiviert diese Nachricht und den Rest)',
  'failed': 'Diese Nachricht konnte nicht zurückgezogen werden',
}

/** Russian retract copy. */
export const ru: Record<keyof typeof zh, string> = {
  'action': 'Отозвать и переделать отсюда (архивирует это сообщение и продолжение)',
  'failed': 'Не удалось отозвать это сообщение',
}

/** Portuguese retract copy. */
export const pt: Record<keyof typeof zh, string> = {
  'action': 'Retirar e refazer a partir daqui (arquiva esta mensagem e o que se segue)',
  'failed': 'Não foi possível retirar esta mensagem',
}

/** Keys of the retract dictionary. */
export type RewindKey = keyof typeof zh

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap { rewind: RewindKey }
}
