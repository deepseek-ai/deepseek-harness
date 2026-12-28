/** Product copy for the Auto mode badge and settings page. */
export const NS = 'autoReview'

/** English dictionary. */
export const en = {
  'risk.low': 'low risk',
  'risk.medium': 'medium risk',
  'risk.high': 'high risk',
  'hover.safe': 'Allowed: safe action',
  'hover.allowed': 'Allowed: {risk}',
  'hover.rejected': 'Rejected: {risk}',
  'hover.forbidden': 'Rejected: conflicts with instructions',
  'hover.stopped': 'Stopped: another call was rejected',
  'hover.userAllowed': 'Allowed by user',
  'hover.userRejected': 'Rejected by user',
  'hover.failed': 'Auto authorization failed',
  'mark.failed': 'Failed',
  'mark.rejected': 'Rejected',
  'mark.stopped': 'Stopped',
  'settings.safe.label': 'Allow safe calls without review',
  'settings.safe.hint': 'Skip the review when every call in a response is safe, such as reading files or editing files that workspace write access allows.',
  'settings.unavailable': 'Auto mode settings aren’t available. Turn the plugin on to edit them.',
  'settings.readOnly': 'Settings are read-only in this deployment',
  'settings.saveFailed': 'The setting wasn’t saved',
}

/** Locale key of this namespace. */
export type AutoReviewLocaleKey = keyof typeof en

/** Chinese dictionary. */
export const zh: Record<AutoReviewLocaleKey, string> = {
  'risk.low': '低风险',
  'risk.medium': '中风险',
  'risk.high': '高风险',
  'hover.safe': '已允许：安全操作',
  'hover.allowed': '已允许：{risk}',
  'hover.rejected': '已拒绝：{risk}',
  'hover.forbidden': '已拒绝：与指令冲突',
  'hover.stopped': '已停止：另一个调用被拒绝',
  'hover.userAllowed': '用户已允许',
  'hover.userRejected': '用户已拒绝',
  'hover.failed': '自动授权失败',
  'mark.failed': '失败',
  'mark.rejected': '已拒绝',
  'mark.stopped': '已停止',
  'settings.safe.label': '安全调用无需审查',
  'settings.safe.hint': '当一次回复中的所有调用都是安全调用时跳过审查，例如读取文件，或编辑工作区写入权限允许的文件。',
  'settings.unavailable': '自动模式设置不可用。启用该插件后即可编辑。',
  'settings.readOnly': '此部署中的设置为只读',
  'settings.saveFailed': '设置未保存',
}

/** Japanese dictionary. */
export const ja: Record<AutoReviewLocaleKey, string> = {
  'risk.low': '低リスク',
  'risk.medium': '中リスク',
  'risk.high': '高リスク',
  'hover.safe': '許可: 安全な操作',
  'hover.allowed': '許可: {risk}',
  'hover.rejected': '拒否: {risk}',
  'hover.forbidden': '拒否: 指示に反する',
  'hover.stopped': '停止: 別の呼び出しが拒否されました',
  'hover.userAllowed': 'ユーザーが許可',
  'hover.userRejected': 'ユーザーが拒否',
  'hover.failed': '自動認可に失敗しました',
  'mark.failed': '失敗',
  'mark.rejected': '拒否',
  'mark.stopped': '停止',
  'settings.safe.label': '安全な呼び出しはレビューしない',
  'settings.safe.hint': '応答内のすべての呼び出しが安全な場合（ファイルの読み取りや、ワークスペースへの書き込み権限で許可されるファイルの編集など）はレビューを省略します。',
  'settings.unavailable': '自動モードの設定を利用できません。プラグインを有効にすると編集できます。',
  'settings.readOnly': 'このデプロイでは設定は読み取り専用です',
  'settings.saveFailed': '設定は保存されませんでした',
}

/** Spanish dictionary. */
export const es: Record<AutoReviewLocaleKey, string> = {
  'risk.low': 'riesgo bajo',
  'risk.medium': 'riesgo medio',
  'risk.high': 'riesgo alto',
  'hover.safe': 'Permitida: acción segura',
  'hover.allowed': 'Permitida: {risk}',
  'hover.rejected': 'Rechazada: {risk}',
  'hover.forbidden': 'Rechazada: contradice las instrucciones',
  'hover.stopped': 'Detenida: se rechazó otra llamada',
  'hover.userAllowed': 'Permitida por el usuario',
  'hover.userRejected': 'Rechazada por el usuario',
  'hover.failed': 'La autorización automática falló',
  'mark.failed': 'Fallida',
  'mark.rejected': 'Rechazada',
  'mark.stopped': 'Detenida',
  'settings.safe.label': 'Permitir llamadas seguras sin revisión',
  'settings.safe.hint': 'Omite la revisión cuando todas las llamadas de una respuesta son seguras, como leer archivos o editar archivos que permite el acceso de escritura al espacio de trabajo.',
  'settings.unavailable': 'La configuración del modo automático no está disponible. Activa el plugin para editarla.',
  'settings.readOnly': 'La configuración es de solo lectura en esta implementación',
  'settings.saveFailed': 'La configuración no se guardó',
}

/** French dictionary. */
export const fr: Record<AutoReviewLocaleKey, string> = {
  'risk.low': 'risque faible',
  'risk.medium': 'risque moyen',
  'risk.high': 'risque élevé',
  'hover.safe': 'Autorisé : action sûre',
  'hover.allowed': 'Autorisé : {risk}',
  'hover.rejected': 'Rejeté : {risk}',
  'hover.forbidden': 'Rejeté : contraire aux instructions',
  'hover.stopped': 'Arrêté : un autre appel a été rejeté',
  'hover.userAllowed': 'Autorisé par l’utilisateur',
  'hover.userRejected': 'Rejeté par l’utilisateur',
  'hover.failed': 'Échec de l’autorisation automatique',
  'mark.failed': 'Échec',
  'mark.rejected': 'Rejeté',
  'mark.stopped': 'Arrêté',
  'settings.safe.label': 'Autoriser les appels sûrs sans examen',
  'settings.safe.hint': 'Ignore l’examen lorsque tous les appels d’une réponse sont sûrs, comme lire des fichiers ou modifier des fichiers autorisés par l’accès en écriture à l’espace de travail.',
  'settings.unavailable': 'Les paramètres du mode automatique ne sont pas disponibles. Activez le plugin pour les modifier.',
  'settings.readOnly': 'Les paramètres sont en lecture seule dans ce déploiement',
  'settings.saveFailed': 'Le paramètre n’a pas été enregistré',
}

/** German dictionary. */
export const de: Record<AutoReviewLocaleKey, string> = {
  'risk.low': 'geringes Risiko',
  'risk.medium': 'mittleres Risiko',
  'risk.high': 'hohes Risiko',
  'hover.safe': 'Erlaubt: sichere Aktion',
  'hover.allowed': 'Erlaubt: {risk}',
  'hover.rejected': 'Abgelehnt: {risk}',
  'hover.forbidden': 'Abgelehnt: widerspricht den Anweisungen',
  'hover.stopped': 'Gestoppt: Ein anderer Aufruf wurde abgelehnt',
  'hover.userAllowed': 'Vom Benutzer erlaubt',
  'hover.userRejected': 'Vom Benutzer abgelehnt',
  'hover.failed': 'Automatische Autorisierung fehlgeschlagen',
  'mark.failed': 'Fehlgeschlagen',
  'mark.rejected': 'Abgelehnt',
  'mark.stopped': 'Gestoppt',
  'settings.safe.label': 'Sichere Aufrufe ohne Prüfung erlauben',
  'settings.safe.hint': 'Überspringt die Prüfung, wenn alle Aufrufe einer Antwort sicher sind, etwa Dateien lesen oder Dateien bearbeiten, die der Schreibzugriff auf den Arbeitsbereich erlaubt.',
  'settings.unavailable': 'Die Einstellungen des Automatikmodus sind nicht verfügbar. Aktivieren Sie das Plugin, um sie zu bearbeiten.',
  'settings.readOnly': 'Die Einstellungen sind in dieser Bereitstellung schreibgeschützt',
  'settings.saveFailed': 'Die Einstellung wurde nicht gespeichert',
}

/** Russian dictionary. */
export const ru: Record<AutoReviewLocaleKey, string> = {
  'risk.low': 'низкий риск',
  'risk.medium': 'средний риск',
  'risk.high': 'высокий риск',
  'hover.safe': 'Разрешён: безопасное действие',
  'hover.allowed': 'Разрешён: {risk}',
  'hover.rejected': 'Отклонён: {risk}',
  'hover.forbidden': 'Отклонён: противоречит инструкциям',
  'hover.stopped': 'Остановлен: другой вызов отклонён',
  'hover.userAllowed': 'Разрешён пользователем',
  'hover.userRejected': 'Отклонён пользователем',
  'hover.failed': 'Сбой автоматической авторизации',
  'mark.failed': 'Сбой',
  'mark.rejected': 'Отклонён',
  'mark.stopped': 'Остановлен',
  'settings.safe.label': 'Разрешать безопасные вызовы без проверки',
  'settings.safe.hint': 'Пропускать проверку, если все вызовы в ответе безопасны, например чтение файлов или изменение файлов, разрешённое доступом на запись в рабочую область.',
  'settings.unavailable': 'Настройки автоматического режима недоступны. Включите плагин, чтобы изменить их.',
  'settings.readOnly': 'В этом развёртывании настройки доступны только для чтения',
  'settings.saveFailed': 'Настройка не сохранена',
}

/** Portuguese dictionary. */
export const pt: Record<AutoReviewLocaleKey, string> = {
  'risk.low': 'risco baixo',
  'risk.medium': 'risco médio',
  'risk.high': 'risco alto',
  'hover.safe': 'Permitida: ação segura',
  'hover.allowed': 'Permitida: {risk}',
  'hover.rejected': 'Rejeitada: {risk}',
  'hover.forbidden': 'Rejeitada: contraria as instruções',
  'hover.stopped': 'Interrompida: outra chamada foi rejeitada',
  'hover.userAllowed': 'Permitida pelo usuário',
  'hover.userRejected': 'Rejeitada pelo usuário',
  'hover.failed': 'Falha na autorização automática',
  'mark.failed': 'Falha',
  'mark.rejected': 'Rejeitada',
  'mark.stopped': 'Interrompida',
  'settings.safe.label': 'Permitir chamadas seguras sem revisão',
  'settings.safe.hint': 'Ignora a revisão quando todas as chamadas de uma resposta são seguras, como ler arquivos ou editar arquivos que o acesso de gravação ao espaço de trabalho permite.',
  'settings.unavailable': 'As configurações do modo automático não estão disponíveis. Ative o plugin para editá-las.',
  'settings.readOnly': 'As configurações são somente leitura nesta implantação',
  'settings.saveFailed': 'A configuração não foi salva',
}
