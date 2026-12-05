/** Localized retract action, confirmation dialog, and failure notice copy. */
export const NS = 'rewind'

/** Chinese retract copy. */
export const zh = {
  'action': '撤回并从此处重来',
  'confirm.title': '确认撤回',
  'confirm.description': '这条消息及之后的内容将被归档，对话将从这条消息之前继续。',
  'confirm.action': '确认并归档',
  'cancel': '取消',
  'close': '关闭',
  'noTurn': '这条消息之前没有已完成的轮次',
  'failed': '无法撤回这条消息，请稍后再试',
}

/** English retract copy. */
export const en: Record<keyof typeof zh, string> = {
  'action': 'Retract and redo from here',
  'confirm.title': 'Confirm retract',
  'confirm.description': 'This message and the messages below will be archived, and the conversation will continue from before it.',
  'confirm.action': 'Retract and archive',
  'cancel': 'Cancel',
  'close': 'Close',
  'noTurn': 'This conversation has no completed turn before this message',
  'failed': 'Could not retract this message. Try again later.',
}

/** Japanese retract copy. */
export const ja: Record<keyof typeof zh, string> = {
  'action': '取り消してここからやり直す',
  'confirm.title': '取り消しの確認',
  'confirm.description': 'このメッセージ以降はアーカイブされ、会話はこのメッセージの前から続きます。',
  'confirm.action': '取り消してアーカイブ',
  'cancel': 'キャンセル',
  'close': '閉じる',
  'noTurn': 'このメッセージの前に完了したターンがありません',
  'failed': 'このメッセージを取り消せませんでした。後でもう一度お試しください。',
}

/** Spanish retract copy. */
export const es: Record<keyof typeof zh, string> = {
  'action': 'Retirar y rehacer desde aquí',
  'confirm.title': 'Confirmar retirada',
  'confirm.description': 'Este mensaje y los siguientes se archivarán, y la conversación continuará desde antes de él.',
  'confirm.action': 'Retirar y archivar',
  'cancel': 'Cancelar',
  'close': 'Cerrar',
  'noTurn': 'Esta conversación no tiene ningún turno completado antes de este mensaje',
  'failed': 'No se pudo retirar este mensaje. Inténtalo de nuevo más tarde.',
}

/** French retract copy. */
export const fr: Record<keyof typeof zh, string> = {
  'action': "Retirer et refaire à partir d'ici",
  'confirm.title': 'Confirmer le retrait',
  'confirm.description': 'Ce message et les suivants seront archivés, et la conversation reprendra avant celui-ci.',
  'confirm.action': 'Retirer et archiver',
  'cancel': 'Annuler',
  'close': 'Fermer',
  'noTurn': "Cette conversation n'a aucun tour terminé avant ce message",
  'failed': 'Impossible de retirer ce message. Réessayez plus tard.',
}

/** German retract copy. */
export const de: Record<keyof typeof zh, string> = {
  'action': 'Zurückziehen und ab hier neu beginnen',
  'confirm.title': 'Zurückziehen bestätigen',
  'confirm.description': 'Diese Nachricht und die folgenden werden archiviert, und das Gespräch wird davor fortgesetzt.',
  'confirm.action': 'Zurückziehen und archivieren',
  'cancel': 'Abbrechen',
  'close': 'Schließen',
  'noTurn': 'Dieses Gespräch hat keine abgeschlossene Runde vor dieser Nachricht',
  'failed': 'Diese Nachricht konnte nicht zurückgezogen werden. Versuche es später erneut.',
}

/** Russian retract copy. */
export const ru: Record<keyof typeof zh, string> = {
  'action': 'Отозвать и переделать отсюда',
  'confirm.title': 'Подтвердить отзыв',
  'confirm.description': 'Это сообщение и последующие будут архивированы, а беседа продолжится с места перед ним.',
  'confirm.action': 'Отозвать и архивировать',
  'cancel': 'Отмена',
  'close': 'Закрыть',
  'noTurn': 'В этой беседе нет завершённого хода перед этим сообщением',
  'failed': 'Не удалось отозвать это сообщение. Попробуйте позже.',
}

/** Portuguese retract copy. */
export const pt: Record<keyof typeof zh, string> = {
  'action': 'Retirar e refazer a partir daqui',
  'confirm.title': 'Confirmar retirada',
  'confirm.description': 'Esta mensagem e as seguintes serão arquivadas, e a conversa continuará de antes dela.',
  'confirm.action': 'Retirar e arquivar',
  'cancel': 'Cancelar',
  'close': 'Fechar',
  'noTurn': 'Esta conversa não tem nenhum turno concluído antes desta mensagem',
  'failed': 'Não foi possível retirar esta mensagem. Tente novamente mais tarde.',
}

/** Keys of the retract dictionary. */
export type RewindKey = keyof typeof zh

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap { rewind: RewindKey }
}
