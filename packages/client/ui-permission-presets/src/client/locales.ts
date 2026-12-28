/** `settings.permission` and `permission.access` namespace dictionaries. */

/** Locale namespace shared by current-session permission pickers and the confirmation host. */
export const PERMISSION_ACCESS_NS = 'permission.access'

/** Simplified Chinese dictionary (the key-set source of truth). */
export const zh = {
  'title': '会话默认权限',
  'description': '选择新会话的默认权限模式',
  'loading': '加载中',
  'unavailable': '不可用',
  'preset.readOnly': '仅可查看',
  'preset.workspaceWrite': '工作区内修改',
  'preset.fullAccess': '完全权限',
  'confirm.title': '确认启用完全权限？',
  'confirm.description': '设为默认后，新会话中模型发出的所有命令都会直接执行，包括危险操作，不会向你请求确认。请谨慎开启，确保你清楚可能带来的后果。',
  'confirm.acknowledge': '我已了解风险，并愿意继续',
  'confirm.cancel': '取消',
  'confirm.enable': '启用完全权限',
} satisfies Record<string, string>

/** The settings.permission namespace key union. */
export type PermissionSettingsKey = keyof typeof zh

/** English dictionary, checked complete against the zh key set. */
export const en = {
  'title': 'Default session permission',
  'description': 'Choose the default permission mode for new sessions',
  'loading': 'Loading',
  'unavailable': 'Unavailable',
  'preset.readOnly': 'Read Only',
  'preset.workspaceWrite': 'Workspace Write',
  'preset.fullAccess': 'Full access',
  'confirm.title': 'Enable Full access?',
  'confirm.description': 'When set as the default, all commands from the model in new sessions run directly without asking for your confirmation, including dangerous ones. Enable with caution and make sure you understand the potential consequences.',
  'confirm.acknowledge': 'I understand the risks and want to continue',
  'confirm.cancel': 'Cancel',
  'confirm.enable': 'Enable Full access',
} satisfies Record<PermissionSettingsKey, string>

/** Simplified Chinese dictionary for the current-session picker and shared confirmation chrome. */
export const accessZh = {
  'mode': '访问模式，当前：{name}',
  'close': '关闭',
  'preset.readOnly': '仅可查看',
  'preset.workspaceWrite': '工作区内修改',
  'preset.fullAccess': '完全权限',
  'confirm.title': '确认启用完全权限？',
  'confirm.description': '开启完全权限后，模型发出的所有命令都会直接执行，包括危险操作，不会向你请求确认。请谨慎开启，确保你清楚可能带来的后果。',
  'confirm.acknowledge': '我已了解风险，并愿意继续',
  'confirm.dontRemind': '下次不再提醒',
  'confirm.cancel': '取消',
  'confirm.enable': '启用完全权限',
} satisfies Record<string, string>

/** Current-session picker and confirmation chrome key union. */
export type PermissionAccessKey = keyof typeof accessZh

/** English dictionary for the current-session picker and shared confirmation chrome. */
export const accessEn = {
  'mode': 'Access mode, current: {name}',
  'close': 'Close',
  'preset.readOnly': 'Read Only',
  'preset.workspaceWrite': 'Workspace Write',
  'preset.fullAccess': 'Full access',
  'confirm.title': 'Enable Full access?',
  'confirm.description': 'With Full access enabled, all commands from the model run directly without asking for your confirmation, including dangerous ones. Enable with caution and make sure you understand the potential consequences.',
  'confirm.acknowledge': 'I understand the risks and want to continue',
  'confirm.dontRemind': 'Don’t remind me next time',
  'confirm.cancel': 'Cancel',
  'confirm.enable': 'Enable Full access',
} satisfies Record<PermissionAccessKey, string>

/** Japanese copy, checked against the English keys. */
export const ja = {
  'title': 'セッションのデフォルト権限',
  'description': '新しいセッションのデフォルトの権限モードを選択',
  'loading': '読み込み中',
  'unavailable': '利用不可',
  'preset.readOnly': '読み取り専用',
  'preset.workspaceWrite': 'ワークスペース書き込み',
  'preset.fullAccess': 'フルアクセス',
  'confirm.title': 'フルアクセスを有効にしますか？',
  'confirm.description': 'デフォルトに設定すると、新しいセッションでは危険な操作を含めモデルが発行するすべてのコマンドが直接実行され、確認は求められません。起こり得る結果を理解したうえで慎重に有効にしてください。',
  'confirm.acknowledge': 'リスクを理解し、続行します',
  'confirm.cancel': 'キャンセル',
  'confirm.enable': 'フルアクセスを有効にする',
} satisfies Record<keyof typeof en, string>

/** Spanish dictionary, checked against the English keys. */
export const es = {
  'title': 'Permiso predeterminado de sesión',
  'description': 'Elija el modo de permiso predeterminado para nuevas sesiones',
  'loading': 'Cargando',
  'unavailable': 'No disponible',
  'preset.readOnly': 'Sólo lectura',
  'preset.workspaceWrite': 'Escritura en el espacio de trabajo',
  'preset.fullAccess': 'Acceso completo',
  'confirm.title': '¿Habilitar acceso completo?',
  'confirm.description': 'Cuando se establece como predeterminado, todos los comandos del modelo en nuevas sesiones se ejecutan directamente sin pedirle confirmación, incluidos los peligrosos. Actívelo con precaución y asegúrese de comprender las posibles consecuencias.',
  'confirm.acknowledge': 'Entiendo los riesgos y quiero continuar.',
  'confirm.cancel': 'Cancelar',
  'confirm.enable': 'Habilitar acceso completo',
} satisfies Record<keyof typeof en, string>

/** French dictionary, checked against the English keys. */
export const fr = {
  'title': 'Autorisation par défaut des sessions',
  'description': "Choisissez le mode d'autorisation par défaut pour les nouvelles sessions",
  'loading': 'Chargement',
  'unavailable': 'Indisponible',
  'preset.readOnly': 'Lecture seule',
  'preset.workspaceWrite': "Écriture dans l'espace de travail",
  'preset.fullAccess': 'Accès complet',
  'confirm.title': "Activer l'accès complet ?",
  'confirm.description': "Défini par défaut, toutes les commandes du modèle dans les nouvelles sessions s'exécutent directement sans vous demander confirmation, y compris les plus dangereuses. Activez-le avec prudence et assurez-vous d'en comprendre les conséquences possibles.",
  'confirm.acknowledge': 'Je comprends les risques et je veux continuer',
  'confirm.cancel': 'Annuler',
  'confirm.enable': "Activer l'accès complet",
} satisfies Record<keyof typeof en, string>

/** German dictionary, checked against the English keys. */
export const de = {
  'title': 'Standardberechtigung für Sitzungen',
  'description': 'Wählen Sie den Standardberechtigungsmodus für neue Sitzungen',
  'loading': 'Laden',
  'unavailable': 'Nicht verfügbar',
  'preset.readOnly': 'Nur lesen',
  'preset.workspaceWrite': 'Arbeitsbereich schreiben',
  'preset.fullAccess': 'Voller Zugriff',
  'confirm.title': 'Vollzugriff aktivieren?',
  'confirm.description': 'Wird Vollzugriff als Standard festgelegt, werden alle Befehle des Modells in neuen Sitzungen direkt und ohne Ihre Bestätigung ausgeführt, einschließlich gefährlicher Befehle. Aktivieren Sie ihn mit Vorsicht und vergewissern Sie sich, dass Sie die möglichen Folgen verstehen.',
  'confirm.acknowledge': 'Ich verstehe die Risiken und möchte weitermachen',
  'confirm.cancel': 'Abbrechen',
  'confirm.enable': 'Aktivieren Sie Vollzugriff',
} satisfies Record<keyof typeof en, string>

/** Russian dictionary, checked against the English keys. */
export const ru = {
  'title': 'Разрешения сессии по умолчанию',
  'description': 'Выберите режим разрешений по умолчанию для новых сессий',
  'loading': 'Загрузка',
  'unavailable': 'Недоступно',
  'preset.readOnly': 'Только чтение',
  'preset.workspaceWrite': 'Запись в рабочем пространстве',
  'preset.fullAccess': 'Полный доступ',
  'confirm.title': 'Включить полный доступ?',
  'confirm.description': 'Если полный доступ выбран по умолчанию, все команды модели в новых сессиях будут выполняться напрямую без запроса подтверждения, включая опасные. Включайте этот режим с осторожностью и убедитесь, что понимаете возможные последствия.',
  'confirm.acknowledge': 'Я понимаю риски и хочу продолжить',
  'confirm.cancel': 'Отмена',
  'confirm.enable': 'Включить полный доступ',
} satisfies Record<keyof typeof en, string>

/** Portuguese dictionary, checked against the English keys. */
export const pt = {
  'title': 'Permissão padrão da sessão',
  'description': 'Escolha o modo de permissão padrão para novas sessões',
  'loading': 'Carregando',
  'unavailable': 'Indisponível',
  'preset.readOnly': 'Somente leitura',
  'preset.workspaceWrite': 'Gravação no espaço de trabalho',
  'preset.fullAccess': 'Acesso total',
  'confirm.title': 'Ativar acesso total?',
  'confirm.description': 'Definido como padrão, todos os comandos do modelo em novas sessões são executados diretamente sem pedir sua confirmação, incluindo comandos perigosos. Ative com cautela e certifique-se de compreender as possíveis consequências.',
  'confirm.acknowledge': 'Entendo os riscos e quero continuar',
  'confirm.cancel': 'Cancelar',
  'confirm.enable': 'Ativar acesso total',
} satisfies Record<keyof typeof en, string>

/** Japanese copy, checked against the English keys. */
export const accessJa = {
  'mode': 'アクセスモード、現在: {name}',
  'close': '閉じる',
  'preset.readOnly': '読み取り専用',
  'preset.workspaceWrite': 'ワークスペース書き込み',
  'preset.fullAccess': 'フルアクセス',
  'confirm.title': 'フルアクセスを有効にしますか？',
  'confirm.description': 'フルアクセスを有効にすると、危険な操作を含めモデルが発行するすべてのコマンドが直接実行され、確認は求められません。起こり得る結果を理解したうえで慎重に有効にしてください。',
  'confirm.acknowledge': 'リスクを理解し、続行します',
  'confirm.dontRemind': '次回から表示しない',
  'confirm.cancel': 'キャンセル',
  'confirm.enable': 'フルアクセスを有効にする',
} satisfies Record<keyof typeof accessEn, string>

/** Spanish dictionary, checked against the English keys. */
export const accessEs = {
  'mode': 'Modo de acceso, actual: {name}',
  'close': 'Cerrar',
  'preset.readOnly': 'Sólo lectura',
  'preset.workspaceWrite': 'Escritura en el espacio de trabajo',
  'preset.fullAccess': 'Acceso completo',
  'confirm.title': '¿Habilitar acceso completo?',
  'confirm.description': 'Con el acceso completo activado, todos los comandos del modelo se ejecutan directamente sin pedirle confirmación, incluidos los peligrosos. Actívelo con precaución y asegúrese de comprender las posibles consecuencias.',
  'confirm.acknowledge': 'Entiendo los riesgos y quiero continuar.',
  'confirm.dontRemind': 'No volver a recordármelo',
  'confirm.cancel': 'Cancelar',
  'confirm.enable': 'Habilitar acceso completo',
} satisfies typeof accessEn

/** French dictionary, checked against the English keys. */
export const accessFr = {
  'mode': "Mode d'accès, actuel : {name}",
  'close': 'Fermer',
  'preset.readOnly': 'Lecture seule',
  'preset.workspaceWrite': "Écriture dans l'espace de travail",
  'preset.fullAccess': 'Accès complet',
  'confirm.title': "Activer l'accès complet ?",
  'confirm.description': "Une fois l'accès complet activé, toutes les commandes du modèle s'exécutent directement sans vous demander confirmation, y compris les plus dangereuses. Activez-le avec prudence et assurez-vous d'en comprendre les conséquences possibles.",
  'confirm.acknowledge': 'Je comprends les risques et je veux continuer',
  'confirm.dontRemind': 'Ne plus me le rappeler',
  'confirm.cancel': 'Annuler',
  'confirm.enable': "Activer l'accès complet",
} satisfies typeof accessEn

/** German dictionary, checked against the English keys. */
export const accessDe = {
  'mode': 'Zugriffsmodus, aktuell: {name}',
  'close': 'Schließen',
  'preset.readOnly': 'Nur lesen',
  'preset.workspaceWrite': 'Arbeitsbereich schreiben',
  'preset.fullAccess': 'Voller Zugriff',
  'confirm.title': 'Vollzugriff aktivieren?',
  'confirm.description': 'Bei aktiviertem Vollzugriff werden alle Befehle des Modells direkt und ohne Ihre Bestätigung ausgeführt, einschließlich gefährlicher Befehle. Aktivieren Sie ihn mit Vorsicht und vergewissern Sie sich, dass Sie die möglichen Folgen verstehen.',
  'confirm.acknowledge': 'Ich verstehe die Risiken und möchte weitermachen',
  'confirm.dontRemind': 'Nicht mehr erinnern',
  'confirm.cancel': 'Abbrechen',
  'confirm.enable': 'Aktivieren Sie Vollzugriff',
} satisfies typeof accessEn

/** Russian dictionary, checked against the English keys. */
export const accessRu = {
  'mode': 'Режим доступа, текущий: {name}',
  'close': 'Закрыть',
  'preset.readOnly': 'Только чтение',
  'preset.workspaceWrite': 'Запись в рабочем пространстве',
  'preset.fullAccess': 'Полный доступ',
  'confirm.title': 'Включить полный доступ?',
  'confirm.description': 'При включённом полном доступе все команды модели выполняются напрямую без запроса подтверждения, включая опасные. Включайте этот режим с осторожностью и убедитесь, что понимаете возможные последствия.',
  'confirm.acknowledge': 'Я понимаю риски и хочу продолжить',
  'confirm.dontRemind': 'Больше не напоминать',
  'confirm.cancel': 'Отмена',
  'confirm.enable': 'Включить полный доступ',
} satisfies typeof accessEn

/** Portuguese dictionary, checked against the English keys. */
export const accessPt = {
  'mode': 'Modo de acesso, atual: {name}',
  'close': 'Fechar',
  'preset.readOnly': 'Somente leitura',
  'preset.workspaceWrite': 'Gravação no espaço de trabalho',
  'preset.fullAccess': 'Acesso total',
  'confirm.title': 'Ativar acesso total?',
  'confirm.description': 'Com o acesso total ativado, todos os comandos do modelo são executados diretamente sem pedir sua confirmação, incluindo comandos perigosos. Ative com cautela e certifique-se de compreender as possíveis consequências.',
  'confirm.acknowledge': 'Entendo os riscos e quero continuar',
  'confirm.dontRemind': 'Não lembrar novamente',
  'confirm.cancel': 'Cancelar',
  'confirm.enable': 'Ativar acesso total',
} satisfies typeof accessEn
