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
  'auto.description': '无沙箱运行；每次回复的工具调用运行前，先由模型对照你的要求进行实验性检查。仅含安全调用（如读取文件、编辑工作区内的文件）的回复跳过检查。',
  'auto.confirm.title': '确认启用自动模式（实验）？',
  'auto.confirm.description': '自动模式不使用沙箱。每次回复中的工具调用运行前，审查模型会对照你的要求检查它们。仅含安全调用（如读取文件、编辑工作区内的文件）的回复不经检查直接运行。只要拒绝其中任一调用，这些调用都不会运行；检查无法进行时会询问你。此功能仍属实验性，可能误放行或误拒绝，并会消耗额外 token。',
  'auto.confirm.acknowledge': '我已了解这些风险，并愿意继续',
  'auto.confirm.enable': '启用自动模式',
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
  'auto.description': 'Run without a sandbox after an experimental model check of each response’s tool calls against your requests. Responses with only safe calls, such as reading files or editing files inside the workspace, skip the check.',
  'auto.confirm.title': 'Enable Auto (experimental)?',
  'auto.confirm.description': 'Auto mode runs without a sandbox. Before the tool calls of each response run, a review model checks them against what you asked for. Responses with only safe calls, such as reading files or editing files inside the workspace, run without the check. If it rejects any call, none of them runs; if the check can’t run, you’re asked. This feature is experimental, can wrongly allow or reject actions, and uses additional tokens.',
  'auto.confirm.acknowledge': 'I understand these risks and want to continue',
  'auto.confirm.enable': 'Enable Auto',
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
  'auto.description': 'サンドボックスなしで実行します。各応答のツール呼び出しは、実行前にモデルがあなたの依頼内容と照らし合わせて実験的に確認します。安全な呼び出し（ファイルの読み取りやワークスペース内のファイル編集など）だけの応答は確認を省略します。',
  'auto.confirm.title': '自動モード（実験的）を有効にしますか？',
  'auto.confirm.description': '自動モードはサンドボックスなしで実行されます。各応答のツール呼び出しを実行する前に、レビューモデルがあなたの依頼内容と照らし合わせて確認します。安全な呼び出し（ファイルの読み取りやワークスペース内のファイル編集など）だけの応答は、確認なしで実行されます。1 件でも拒否されるとその応答の呼び出しはどれも実行されず、確認を実行できない場合はあなたに確認します。この機能は実験的であり、操作を誤って許可・拒否する可能性があり、追加のトークンを消費します。',
  'auto.confirm.acknowledge': 'これらのリスクを理解し、続行します',
  'auto.confirm.enable': '自動モードを有効にする',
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
  'auto.description': 'Se ejecuta sin zona de pruebas; un modelo comprueba de forma experimental las llamadas a herramientas de cada respuesta frente a lo que pediste. Las respuestas con solo llamadas seguras, como leer archivos o editar archivos del espacio de trabajo, omiten la comprobación.',
  'auto.confirm.title': '¿Habilitar el modo automático (experimental)?',
  'auto.confirm.description': 'El modo automático se ejecuta sin zona de pruebas. Antes de ejecutar las llamadas a herramientas de cada respuesta, un modelo de revisión las comprueba frente a lo que pediste. Las respuestas con solo llamadas seguras, como leer archivos o editar archivos del espacio de trabajo, se ejecutan sin comprobación. Si rechaza alguna llamada, no se ejecuta ninguna; si la comprobación no puede realizarse, se te pregunta. Esta función es experimental, puede permitir o rechazar acciones por error y usa tokens adicionales.',
  'auto.confirm.acknowledge': 'Entiendo estos riesgos y quiero continuar',
  'auto.confirm.enable': 'Habilitar el modo automático',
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
  'auto.description': 'S’exécute sans bac à sable ; un modèle vérifie à titre expérimental les appels d’outils de chaque réponse au regard de vos demandes. Les réponses ne contenant que des appels sûrs, comme lire des fichiers ou modifier des fichiers de l’espace de travail, ne sont pas vérifiées.',
  'auto.confirm.title': 'Activer le mode automatique (expérimental) ?',
  'auto.confirm.description': 'Le mode automatique s’exécute sans bac à sable. Avant l’exécution des appels d’outils de chaque réponse, un modèle d’examen les vérifie au regard de ce que vous avez demandé. Les réponses ne contenant que des appels sûrs, comme lire des fichiers ou modifier des fichiers de l’espace de travail, s’exécutent sans vérification. S’il rejette un appel, aucun ne s’exécute ; si la vérification ne peut pas avoir lieu, vous êtes consulté. Cette fonctionnalité est expérimentale, peut autoriser ou rejeter des actions à tort et utilise des jetons supplémentaires.',
  'auto.confirm.acknowledge': 'Je comprends ces risques et je veux continuer',
  'auto.confirm.enable': 'Activer le mode automatique',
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
  'auto.description': 'Läuft ohne Sandbox; ein Modell prüft die Tool-Aufrufe jeder Antwort experimentell anhand Ihrer Anforderungen. Antworten mit ausschließlich sicheren Aufrufen, etwa Dateien lesen oder Dateien im Arbeitsbereich bearbeiten, werden nicht geprüft.',
  'auto.confirm.title': 'Automatikmodus aktivieren (experimentell)?',
  'auto.confirm.description': 'Der Automatikmodus läuft ohne Sandbox. Bevor die Tool-Aufrufe einer Antwort laufen, prüft ein Prüfmodell sie anhand Ihrer Anforderungen. Antworten mit ausschließlich sicheren Aufrufen, etwa Dateien lesen oder Dateien im Arbeitsbereich bearbeiten, laufen ohne Prüfung. Lehnt es einen Aufruf ab, läuft keiner davon; kann die Prüfung nicht laufen, werden Sie gefragt. Diese Funktion ist experimentell, kann Aktionen fälschlich zulassen oder ablehnen und verbraucht zusätzliche Token.',
  'auto.confirm.acknowledge': 'Ich verstehe diese Risiken und möchte weitermachen',
  'auto.confirm.enable': 'Automatikmodus aktivieren',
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
  'auto.description': 'Работает без песочницы; модель в экспериментальном режиме сверяет вызовы инструментов каждого ответа с вашими запросами. Ответы только с безопасными вызовами, например чтением файлов или изменением файлов в рабочей области, не проверяются.',
  'auto.confirm.title': 'Включить автоматический режим (экспериментально)?',
  'auto.confirm.description': 'Автоматический режим работает без песочницы. Перед выполнением вызовов инструментов каждого ответа модель проверки сверяет их с вашими запросами. Ответы только с безопасными вызовами, например чтением файлов или изменением файлов в рабочей области, выполняются без проверки. Если она отклоняет хотя бы один вызов, не выполняется ни один; если проверку выполнить не удаётся, вас спросят. Эта функция экспериментальная, может ошибочно разрешать или отклонять действия и расходует дополнительные токены.',
  'auto.confirm.acknowledge': 'Я понимаю эти риски и хочу продолжить',
  'auto.confirm.enable': 'Включить автоматический режим',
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
  'auto.description': 'Executa sem sandbox; um modelo verifica de forma experimental as chamadas de ferramentas de cada resposta em relação ao que você pediu. Respostas apenas com chamadas seguras, como ler arquivos ou editar arquivos do espaço de trabalho, dispensam a verificação.',
  'auto.confirm.title': 'Ativar o modo automático (experimental)?',
  'auto.confirm.description': 'O modo automático é executado sem sandbox. Antes de executar as chamadas de ferramentas de cada resposta, um modelo de revisão as verifica em relação ao que você pediu. Respostas apenas com chamadas seguras, como ler arquivos ou editar arquivos do espaço de trabalho, são executadas sem verificação. Se rejeitar alguma chamada, nenhuma é executada; se a verificação não puder ser feita, você é consultado. Este recurso é experimental, pode permitir ou rejeitar ações por engano e usa tokens adicionais.',
  'auto.confirm.acknowledge': 'Entendo esses riscos e quero continuar',
  'auto.confirm.enable': 'Ativar o modo automático',
} satisfies typeof accessEn
