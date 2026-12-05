/** Localized retract action and failure notice copy. */
export const NS = 'rewind'

/** Chinese retract copy. */
export const zh = {
  action: '撤回并从此处重来',
  noTurn: '这条消息之前没有已完成的轮次',
  failed: '无法撤回这条消息，请稍后再试',
}

/** English retract copy. */
export const en: Record<keyof typeof zh, string> = {
  action: 'Retract and redo from here',
  noTurn: 'This conversation has no completed turn before this message',
  failed: 'Could not retract this message. Try again later.',
}

/** Japanese retract copy. */
export const ja: Record<keyof typeof zh, string> = {
  action: '取り消してここからやり直す',
  noTurn: 'このメッセージの前に完了したターンがありません',
  failed: 'このメッセージを取り消せませんでした。後でもう一度お試しください。',
}

/** Spanish retract copy. */
export const es: Record<keyof typeof zh, string> = {
  action: 'Retirar y rehacer desde aquí',
  noTurn: 'Esta conversación no tiene ningún turno completado antes de este mensaje',
  failed: 'No se pudo retirar este mensaje. Inténtalo de nuevo más tarde.',
}

/** French retract copy. */
export const fr: Record<keyof typeof zh, string> = {
  action: "Retirer et refaire à partir d'ici",
  noTurn: "Cette conversation n'a aucun tour terminé avant ce message",
  failed: 'Impossible de retirer ce message. Réessayez plus tard.',
}

/** German retract copy. */
export const de: Record<keyof typeof zh, string> = {
  action: 'Zurückziehen und ab hier neu beginnen',
  noTurn: 'Dieses Gespräch hat keine abgeschlossene Runde vor dieser Nachricht',
  failed: 'Diese Nachricht konnte nicht zurückgezogen werden. Versuche es später erneut.',
}

/** Russian retract copy. */
export const ru: Record<keyof typeof zh, string> = {
  action: 'Отозвать и переделать отсюда',
  noTurn: 'В этой беседе нет завершённого хода перед этим сообщением',
  failed: 'Не удалось отозвать это сообщение. Попробуйте позже.',
}

/** Portuguese retract copy. */
export const pt: Record<keyof typeof zh, string> = {
  action: 'Retirar e refazer a partir daqui',
  noTurn: 'Esta conversa não tem nenhum turno concluído antes desta mensagem',
  failed: 'Não foi possível retirar esta mensagem. Tente novamente mais tarde.',
}

/** Keys of the retract dictionary. */
export type RewindKey = keyof typeof zh

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap { rewind: RewindKey }
}
