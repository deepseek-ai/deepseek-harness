/** `settings.permission` namespace dictionaries (the Permission row's copy). */

/** Locale namespace shared by both current-session permission pickers. */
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
  'confirm.description': '启用完全权限后，新会话将减少确认步骤，并且可以直接执行更多操作，包括敏感操作、文件修改或外部命令。仅建议在你信任后续任务时使用。',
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
  'confirm.description': 'Full access lets new sessions reduce confirmation steps and perform more actions directly, including sensitive operations, file changes, or external commands. Only use it when you trust subsequent tasks.',
  'confirm.acknowledge': 'I understand the risks and want to continue',
  'confirm.cancel': 'Cancel',
  'confirm.enable': 'Enable Full access',
} satisfies Record<PermissionSettingsKey, string>

/** Simplified Chinese dictionary for the current-session popup gate. */
export const accessZh = {
  'mode': '访问模式，当前：{name}',
  'close': '关闭',
  'preset.readOnly': '仅可查看',
  'preset.workspaceWrite': '工作区内修改',
  'preset.fullAccess': '完全权限',
  'confirm.title': '确认启用完全权限？',
  'confirm.description': '启用完全权限后，智能体将减少确认步骤，并且可以直接执行更多操作，包括敏感操作、文件修改或外部命令。仅建议在你信任当前任务时使用。',
  'confirm.acknowledge': '我已了解风险，并愿意继续',
  'confirm.cancel': '取消',
  'confirm.enable': '启用完全权限',
  'auto.label': '自动',
  'auto.badge': 'EXP',
  'auto.description': '无沙箱运行，操作执行前由模型自动判断是否危险。',
  'auto.confirm.title': '确认启用自动权限（实验）？',
  'auto.confirm.description': '自动模式不启用沙箱：Agent 的命令会直接在这台机器上执行，不再逐次向你确认。执行前由另一个模型审查并拦截它判断为危险的操作，但无法拦下所有不安全的操作。',
  'auto.confirm.acknowledge': '我已了解这些风险，并愿意继续',
  'auto.confirm.dontRemind': '下次不再提醒',
  'auto.confirm.enable': '启用自动模式',
  'auto.confirm.settings': '前往设置',
  'auto.confirm.reviewModel': '审查模型：',
  'auto.confirm.reviewModel.session': '与对话相同',
  'auto.confirm.cost': '使用与对话相同的模型会增加 40%–80% 的 token 花销',
} satisfies Record<string, string>

/** Current-session popup-gate key union. */
export type PermissionAccessKey = keyof typeof accessZh

/** English dictionary for the current-session popup gate. */
export const accessEn = {
  'mode': 'Access mode, current: {name}',
  'close': 'Close',
  'preset.readOnly': 'Read Only',
  'preset.workspaceWrite': 'Workspace Write',
  'preset.fullAccess': 'Full access',
  'confirm.title': 'Enable Full access?',
  'confirm.description': 'Full access reduces confirmation steps and lets the agent perform more actions directly, including sensitive operations, file changes, or external commands. Only use it when you trust the current task.',
  'confirm.acknowledge': 'I understand the risks and want to continue',
  'confirm.cancel': 'Cancel',
  'confirm.enable': 'Enable Full access',
  'auto.label': 'Auto',
  'auto.badge': 'EXP',
  'auto.description': 'Automatically judge whether the agent’s actions are dangerous before they run, without a sandbox.',
  'auto.confirm.title': 'Enable Auto permission (experimental)?',
  'auto.confirm.description': 'Auto mode runs without a sandbox: the agent’s commands execute directly on this machine, without asking you for confirmation. Another model reviews them first and blocks the ones it judges dangerous, but it can’t catch every unsafe action.',
  'auto.confirm.acknowledge': 'I understand these risks and want to continue',
  'auto.confirm.dontRemind': 'Don’t remind me next time',
  'auto.confirm.enable': 'Enable Auto',
  'auto.confirm.settings': 'Open settings',
  'auto.confirm.reviewModel': 'Review model:',
  'auto.confirm.reviewModel.session': 'Same as conversation',
  'auto.confirm.cost': 'Using the same model as the conversation adds 40–80% in token costs',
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
  'confirm.description': 'フルアクセスでは、新しいセッションで確認ステップが減り、機密操作・ファイル変更・外部コマンドなど多くの操作を直接実行できるようになります。以降のタスクを信頼できる場合にのみ使用してください。',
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
  'confirm.description': 'El acceso completo permite que las nuevas sesiones reduzcan los pasos de confirmación y realicen más acciones directamente, incluidas operaciones confidenciales, cambios de archivos o comandos externos. Úselo sólo cuando confíe en las tareas posteriores.',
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
  'confirm.description': "L'accès complet permet aux nouvelles sessions de réduire les étapes de confirmation et d'effectuer directement davantage d'actions, notamment des opérations sensibles, des modifications de fichiers ou des commandes externes. Utilisez-le uniquement lorsque vous faites confiance aux tâches suivantes.",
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
  'confirm.description': 'Durch den vollständigen Zugriff können neue Sitzungen die Bestätigungsschritte reduzieren und mehr Aktionen direkt ausführen, einschließlich vertraulicher Vorgänge, Dateiänderungen oder externer Befehle. Verwenden Sie es nur, wenn Sie nachfolgenden Aufgaben vertrauen.',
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
  'confirm.description': 'Полный доступ позволяет новым сессиям сократить количество шагов подтверждения и напрямую выполнять больше действий, включая чувствительные операции, изменение файлов или внешние команды. Используйте его только в том случае, если вы доверяете последующим задачам.',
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
  'confirm.description': 'O acesso total permite que novas sessões reduzam as etapas de confirmação e executem mais ações diretamente, incluindo operações confidenciais, alterações de arquivos ou comandos externos. Use-o apenas quando confiar nas tarefas subsequentes.',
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
  'confirm.description': 'フルアクセスでは確認ステップが減り、エージェントが機密操作・ファイル変更・外部コマンドなど多くの操作を直接実行できるようになります。現在のタスクを信頼できる場合にのみ使用してください。',
  'confirm.acknowledge': 'リスクを理解し、続行します',
  'confirm.cancel': 'キャンセル',
  'confirm.enable': 'フルアクセスを有効にする',
  'auto.label': '自動',
  'auto.badge': 'EXP',
  'auto.description': 'サンドボックスなしで実行し、操作の実行前にモデルが危険かどうかを自動判定します。',
  'auto.confirm.title': '自動モード（実験的）を有効にしますか？',
  'auto.confirm.description': '自動モードはサンドボックスなしで動作し、エージェントのコマンドはこのマシン上で直接、確認を挟まずに実行されます。実行前に別のモデルが危険と判断した操作をブロックしますが、安全でない操作をすべて防げるわけではありません。',
  'auto.confirm.acknowledge': 'これらのリスクを理解したうえで続行します',
  'auto.confirm.dontRemind': '次回から表示しない',
  'auto.confirm.enable': '自動モードを有効にする',
  'auto.confirm.settings': '設定を開く',
  'auto.confirm.reviewModel': 'レビューモデル：',
  'auto.confirm.reviewModel.session': '会話と同じ',
  'auto.confirm.cost': '会話と同じモデルを使うとトークン費用が 40〜80% 増えます',
} satisfies Record<keyof typeof accessEn, string>

/** Spanish dictionary, checked against the English keys. */
export const accessEs = {
  'mode': 'Modo de acceso, actual: {name}',
  'close': 'Cerrar',
  'preset.readOnly': 'Sólo lectura',
  'preset.workspaceWrite': 'Escritura en el espacio de trabajo',
  'preset.fullAccess': 'Acceso completo',
  'confirm.title': '¿Habilitar acceso completo?',
  'confirm.description': 'El acceso completo reduce los pasos de confirmación y permite al agente realizar más acciones directamente, incluidas operaciones confidenciales, cambios de archivos o comandos externos. Úselo solo cuando confíe en la tarea actual.',
  'confirm.acknowledge': 'Entiendo los riesgos y quiero continuar.',
  'confirm.cancel': 'Cancelar',
  'confirm.enable': 'Habilitar acceso completo',
  'auto.label': 'Automático',
  'auto.badge': 'EXP',
  'auto.description': 'Ejecuta sin zona de pruebas y evalúa automáticamente con un modelo si las acciones del agente son peligrosas antes de ejecutarlas.',
  'auto.confirm.title': '¿Habilitar el modo automático (experimental)?',
  'auto.confirm.description': 'El modo automático funciona sin zona de pruebas: los comandos del agente se ejecutan directamente en este equipo, sin pedirle confirmación. Otro modelo los revisa antes y bloquea los que considera peligrosos, pero no puede detectar todas las acciones inseguras.',
  'auto.confirm.acknowledge': 'Entiendo estos riesgos y quiero continuar',
  'auto.confirm.dontRemind': 'No volver a recordármelo',
  'auto.confirm.enable': 'Habilitar el modo automático',
  'auto.confirm.settings': 'Abrir ajustes',
  'auto.confirm.reviewModel': 'Modelo de revisión:',
  'auto.confirm.reviewModel.session': 'Igual que la conversación',
  'auto.confirm.cost': 'Usar el mismo modelo que la conversación añade entre un 40 % y un 80 % al coste de tokens',
} satisfies typeof accessEn

/** French dictionary, checked against the English keys. */
export const accessFr = {
  'mode': "Mode d'accès, actuel : {name}",
  'close': 'Fermer',
  'preset.readOnly': 'Lecture seule',
  'preset.workspaceWrite': "Écriture dans l'espace de travail",
  'preset.fullAccess': 'Accès complet',
  'confirm.title': "Activer l'accès complet ?",
  'confirm.description': "L'accès complet réduit les étapes de confirmation et permet à l'agent d'effectuer directement davantage d'actions, notamment des opérations sensibles, des modifications de fichiers ou des commandes externes. Utilisez-le uniquement lorsque vous faites confiance à la tâche en cours.",
  'confirm.acknowledge': 'Je comprends les risques et je veux continuer',
  'confirm.cancel': 'Annuler',
  'confirm.enable': "Activer l'accès complet",
  'auto.label': 'Automatique',
  'auto.badge': 'EXP',
  'auto.description': 'S’exécute sans bac à sable et évalue automatiquement avec un modèle si les actions de l’agent sont dangereuses avant leur exécution.',
  'auto.confirm.title': 'Activer le mode automatique (expérimental) ?',
  'auto.confirm.description': 'Le mode automatique s’exécute sans bac à sable : les commandes de l’agent s’exécutent directement sur cette machine, sans vous demander de confirmation. Un autre modèle les examine au préalable et bloque celles qu’il juge dangereuses, mais il ne peut pas intercepter toutes les actions dangereuses.',
  'auto.confirm.acknowledge': 'Je comprends ces risques et je veux continuer',
  'auto.confirm.dontRemind': 'Ne plus me le rappeler',
  'auto.confirm.enable': 'Activer le mode automatique',
  'auto.confirm.settings': 'Ouvrir les réglages',
  'auto.confirm.reviewModel': 'Modèle d’examen :',
  'auto.confirm.reviewModel.session': 'Comme la conversation',
  'auto.confirm.cost': 'Utiliser le même modèle que la conversation augmente le coût en jetons de 40 à 80 %',
} satisfies typeof accessEn

/** German dictionary, checked against the English keys. */
export const accessDe = {
  'mode': 'Zugriffsmodus, aktuell: {name}',
  'close': 'Schließen',
  'preset.readOnly': 'Nur lesen',
  'preset.workspaceWrite': 'Arbeitsbereich schreiben',
  'preset.fullAccess': 'Voller Zugriff',
  'confirm.title': 'Vollzugriff aktivieren?',
  'confirm.description': 'Durch den Vollzugriff werden Bestätigungsschritte reduziert und der Agent kann mehr Aktionen direkt ausführen, einschließlich vertraulicher Vorgänge, Dateiänderungen oder externer Befehle. Verwenden Sie es nur, wenn Sie der aktuellen Aufgabe vertrauen.',
  'confirm.acknowledge': 'Ich verstehe die Risiken und möchte weitermachen',
  'confirm.cancel': 'Abbrechen',
  'confirm.enable': 'Aktivieren Sie Vollzugriff',
  'auto.label': 'Automatisch',
  'auto.badge': 'EXP',
  'auto.description': 'Läuft ohne Sandbox und beurteilt vor der Ausführung mithilfe eines Modells automatisch, ob Aktionen des Agenten gefährlich sind.',
  'auto.confirm.title': 'Automatikmodus aktivieren (experimentell)?',
  'auto.confirm.description': 'Der Automatikmodus läuft ohne Sandbox: Die Befehle des Agenten werden direkt auf diesem Rechner ausgeführt, ohne Sie um Bestätigung zu bitten. Ein weiteres Modell prüft sie vorab und blockiert, was es als gefährlich einstuft, kann aber nicht jede unsichere Aktion abfangen.',
  'auto.confirm.acknowledge': 'Ich verstehe diese Risiken und möchte fortfahren',
  'auto.confirm.dontRemind': 'Nicht mehr erinnern',
  'auto.confirm.enable': 'Automatikmodus aktivieren',
  'auto.confirm.settings': 'Einstellungen öffnen',
  'auto.confirm.reviewModel': 'Prüfmodell:',
  'auto.confirm.reviewModel.session': 'Wie im Gespräch',
  'auto.confirm.cost': 'Die Nutzung desselben Modells wie im Gespräch erhöht die Token-Kosten um 40–80 %',
} satisfies typeof accessEn

/** Russian dictionary, checked against the English keys. */
export const accessRu = {
  'mode': 'Режим доступа, текущий: {name}',
  'close': 'Закрыть',
  'preset.readOnly': 'Только чтение',
  'preset.workspaceWrite': 'Запись в рабочем пространстве',
  'preset.fullAccess': 'Полный доступ',
  'confirm.title': 'Включить полный доступ?',
  'confirm.description': 'Полный доступ сокращает количество шагов подтверждения и позволяет агенту напрямую выполнять больше действий, включая чувствительные операции, изменение файлов или внешние команды. Используйте его только в том случае, если вы доверяете текущей задаче.',
  'confirm.acknowledge': 'Я понимаю риски и хочу продолжить',
  'confirm.cancel': 'Отмена',
  'confirm.enable': 'Включить полный доступ',
  'auto.label': 'Авто',
  'auto.badge': 'EXP',
  'auto.description': 'Работает без песочницы и перед выполнением с помощью модели автоматически определяет, опасны ли действия агента.',
  'auto.confirm.title': 'Включить автоматический режим (экспериментально)?',
  'auto.confirm.description': 'В автоматическом режиме песочница не используется: команды агента выполняются напрямую на этой машине, без запроса подтверждения. Другая модель проверяет их заранее и блокирует те, что сочтёт опасными, но не может перехватить все небезопасные действия.',
  'auto.confirm.acknowledge': 'Я понимаю эти риски и хочу продолжить',
  'auto.confirm.dontRemind': 'Больше не напоминать',
  'auto.confirm.enable': 'Включить автоматический режим',
  'auto.confirm.settings': 'Открыть настройки',
  'auto.confirm.reviewModel': 'Модель проверки:',
  'auto.confirm.reviewModel.session': 'Как в диалоге',
  'auto.confirm.cost': 'Использование той же модели, что и в диалоге, увеличивает расход токенов на 40–80 %',
} satisfies typeof accessEn

/** Portuguese dictionary, checked against the English keys. */
export const accessPt = {
  'mode': 'Modo de acesso, atual: {name}',
  'close': 'Fechar',
  'preset.readOnly': 'Somente leitura',
  'preset.workspaceWrite': 'Gravação no espaço de trabalho',
  'preset.fullAccess': 'Acesso total',
  'confirm.title': 'Ativar acesso total?',
  'confirm.description': 'O acesso total reduz as etapas de confirmação e permite que o agente execute mais ações diretamente, incluindo operações confidenciais, alterações de arquivos ou comandos externos. Use-o apenas quando confiar na tarefa atual.',
  'confirm.acknowledge': 'Entendo os riscos e quero continuar',
  'confirm.cancel': 'Cancelar',
  'confirm.enable': 'Ativar acesso total',
  'auto.label': 'Automático',
  'auto.badge': 'EXP',
  'auto.description': 'Executa sem sandbox e avalia automaticamente com um modelo se as ações do agente são perigosas antes da execução.',
  'auto.confirm.title': 'Ativar o modo automático (experimental)?',
  'auto.confirm.description': 'O modo automático funciona sem sandbox: os comandos do agente são executados diretamente nesta máquina, sem pedir sua confirmação. Outro modelo os revisa antes e bloqueia os que julgar perigosos, mas não consegue barrar todas as ações inseguras.',
  'auto.confirm.acknowledge': 'Entendo esses riscos e quero continuar',
  'auto.confirm.dontRemind': 'Não lembrar novamente',
  'auto.confirm.enable': 'Ativar o modo automático',
  'auto.confirm.settings': 'Abrir configurações',
  'auto.confirm.reviewModel': 'Modelo de revisão:',
  'auto.confirm.reviewModel.session': 'Igual à conversa',
  'auto.confirm.cost': 'Usar o mesmo modelo da conversa aumenta o gasto de tokens em 40%–80%',
} satisfies typeof accessEn
