/** Locale bundles for the agent-preset hero chip, header label, and management section. */

import { guideEn, guideJa, guideEs, guideFr, guideDe, guideRu, guidePt, guideZh, type PresetGuideKey } from './guide-locales.ts'

/** Locale keys these surfaces render. */
export type AgentPresetSettingsKey =
  | PresetGuideKey
  | 'builtInGroup'
  | 'customGroup'
  | 'seatHint'
  | 'composerSeatHint'
  | 'composerSeatLabel'
  | 'composerNoticeTitle'
  | 'composerNoticeBody'
  | 'headerHint'
  | 'nav'
  | 'sectionIntro'
  | 'setDefault'
  | 'view'
  | 'presetStandardName'
  | 'presetStandardDescription'
  | 'presetChatName'
  | 'presetChatDescription'
  | 'presetAgentName'
  | 'presetAgentDescription'
  | 'presetMinimalName'
  | 'presetMinimalDescription'
  | 'inUse'
  | 'noDescription'
  | 'brokenBadge'
  | 'switchRefused'
  | 'advancedSettings'
  | 'enableChat'
  | 'chatHint'
  | 'chatDefaultHint'
  | 'chatSaveError'
  | 'legacyEnabled'
  | 'legacyHint'
  | 'chooseMode'
  | 'legacySaveError'
  | 'modePrompt'
  | 'pluginPrompt'
  | 'close'
  | 'creatorDraft'
  | 'createPlugin'
  | 'createPluginDescription'
  | 'createPluginChecking'
  | 'createPluginUnavailable'
  | 'createPluginMissing'

/** English copy. */
export const en: Record<AgentPresetSettingsKey, string> = {
  ...guideEn,
  builtInGroup: 'Built-in', customGroup: 'Custom',
  sectionIntro: 'Choose the default mode for new tasks. If several modes are available, you can switch before sending the first message.',

  seatHint: 'Choose a mode for your new task',
  composerSeatHint: 'Choose a mode to continue this task',
  composerSeatLabel: 'Session mode: {name}',
  composerNoticeTitle: 'You can switch modes before starting the conversation',
  composerNoticeBody: 'Choose Agent Mode to write code, draft documents, or analyze data. Use Chat mode for questions and web searches.',
  headerHint: 'The mode selected when this task started',
  nav: 'Session modes',

  setDefault: 'Set as new task default',
  view: 'View configuration',

  presetStandardName: 'Legacy mode',
  presetStandardDescription: 'The agent calls tools directly to search, edit files, and run commands. Use this mode for workflows that depend on direct tool calls.',
  presetChatName: 'Chat mode',
  presetChatDescription:
    'A conversation close to DeepSeek Chat on the web. It searches the web and reads links as needed, and does not read or change files or run commands.',
  presetAgentName: 'Agent Mode',
  presetAgentDescription: 'Write code, draft documents, and analyze data. With Computer Use enabled, the agent can work in apps you authorize.',
  presetMinimalName: 'Minimal mode',
  presetMinimalDescription:
    'The agent uses a terminal and image reading, with context compaction. Useful for testing and comparing its basic performance.',

  inUse: 'New task default',

  noDescription: 'No description.',
  brokenBadge: 'Failed to load',

  switchRefused: 'Could not switch to {name}: {reason}',
  advancedSettings: 'Advanced settings',
  enableChat: 'Enable Chat mode',
  chatHint: 'When enabled, you can select Chat mode for new tasks.',
  chatDefaultHint: 'Choose another default mode before turning off Chat.',
  chatSaveError: 'Could not save the Chat mode setting. Try again.',
  legacyEnabled: 'Enable legacy mode (formerly Standard mode)',
  legacyHint: 'When enabled, you can select Legacy mode for new tasks.',
  chooseMode: 'Choose a mode',
  legacySaveError: 'Could not save the legacy mode setting. Try again.',
  modePrompt: 'Help me create a custom session mode.',
  pluginPrompt: 'Help me create a DSH plugin.',

  close: 'Close',

  creatorDraft: 'Let the agent create a session mode',
  createPlugin: 'Let the agent create a plugin',
  createPluginDescription: 'Create a DSH plugin in Agent Mode',
  createPluginChecking: 'Checking whether Agent Mode is available',
  createPluginUnavailable: 'Temporarily unavailable. Reopen this menu to retry',
  createPluginMissing: 'Agent Mode is unavailable in this configuration',
}

/** Simplified Chinese copy. */
export const zh: Record<AgentPresetSettingsKey, string> = {
  ...guideZh,
  builtInGroup: '内置', customGroup: '自定义',
  sectionIntro: '选择新任务的默认模式。有多个模式可选时，你可以在发送第一条消息前切换。',

  seatHint: '选择新任务的会话模式',
  composerSeatHint: '选择继续本任务的会话模式',
  composerSeatLabel: '会话模式：{name}',
  composerNoticeTitle: '开始对话前可以切换模式',
  composerNoticeBody: '编写代码、撰写文档或分析数据请选择「智能体模式」。提问和联网搜索可用「聊天模式」。',
  headerHint: '本任务开始时选择的会话模式',
  nav: '会话模式',

  setDefault: '设为新任务默认',
  view: '查看配置',

  presetStandardName: '传统模式',
  presetStandardDescription: 'Agent 直接调用工具来检索资料、编辑文件和运行命令，适用于依赖直接调用工具的工作流。',
  presetChatName: '聊天模式',
  presetChatDescription:
    '接近 DeepSeek 网页端的对话体验：按需联网搜索、阅读链接后作答。不读写文件，也不运行命令。',
  presetAgentName: '智能体模式',
  presetAgentDescription: '编写代码、撰写文档、分析数据。开启「自动电脑操作」后，智能体还可以操作你授权的应用。',
  presetMinimalName: '极简模式',
  presetMinimalDescription: 'Agent 使用终端和图片读取工具，并支持上下文压缩，适合测试和对比其基础表现。',

  inUse: '新任务默认',

  noDescription: '暂无描述。',
  brokenBadge: '加载失败',

  switchRefused: '无法切换到「{name}」：{reason}',
  advancedSettings: '高级设置',
  enableChat: '启用聊天模式',
  chatHint: '启用后，可在新任务中选择聊天模式。',
  chatDefaultHint: '请先选择其他默认模式，再关闭聊天模式',
  chatSaveError: '无法保存聊天模式设置，请重试',
  legacyEnabled: '启用传统模式（原标准模式）',
  legacyHint: '启用后，可在新任务中选择传统模式。',
  chooseMode: '选择模式',
  legacySaveError: '无法保存传统模式设置，请重试',
  modePrompt: '帮我创建一个自定义会话模式。',
  pluginPrompt: '帮我创建一个 DSH 插件。',

  close: '关闭',

  creatorDraft: '让 Agent 创建会话模式',
  createPlugin: '让 Agent 创建插件',
  createPluginDescription: '在智能体模式下创建 DSH 插件',
  createPluginChecking: '正在确认智能体模式是否可用',
  createPluginUnavailable: '暂时不可用，请重新打开菜单重试',
  createPluginMissing: '当前配置未提供智能体模式',
}

// The resolution itself is the shared fold in `dsh-agent-preset-registry/display`,
// re-exported here so every surface in this plugin reads one path; the
// Settings plugin list inlines the same fold over this plugin's dictionaries.
export { isBuiltInPreset, presetDisplayText } from '@deepseek-ai/dsh-agent-preset-registry/display'
export type { PresetDisplaySource, PresetDisplayText } from '@deepseek-ai/dsh-agent-preset-registry/types'

/** Japanese copy, checked against the English keys. */
export const ja = {
  ...guideJa,
  'builtInGroup': '組み込み',
  'customGroup': 'カスタム',
  sectionIntro: '新しいタスクの既定のモードを選びます。利用できるモードが複数ある場合は、最初のメッセージを送る前に切り替えられます。',
  seatHint: '新しいタスクのモードを選択',
  composerSeatHint: 'このタスクを続けるモードを選択',
  composerSeatLabel: 'セッションモード：{name}',
  'composerNoticeTitle': '会話を始める前にモードを切り替えられます',
  composerNoticeBody: 'コードの作成や文書作成、データ分析にはエージェントモード、質問やウェブ検索にはチャットモードを選びます。',
  headerHint: 'タスク開始時に選んだモード',
  nav: 'セッションモード',
  'setDefault': '新しいタスクの既定に設定',
  'view': '設定を表示',
  presetStandardName: 'レガシーモード',
  presetStandardDescription: 'ツールを直接呼び出して検索、ファイル編集、コマンド実行を行います。直接のツール呼び出しが必要な作業に適しています。',
  'presetChatName': 'チャットモード',
  'presetChatDescription':
    'DeepSeek ウェブ版に近い会話体験です。必要に応じてウェブ検索やリンクの読み取りを行って回答します。ファイルの読み書きやコマンドの実行は行いません。',
  presetAgentName: 'エージェントモード',
  presetAgentDescription: 'コードの作成、文書の作成、データの分析ができます。Computer Use を有効にすると、許可したアプリも操作できます。',
  'presetMinimalName': '最小モード',
  'presetMinimalDescription': 'エージェントはターミナルと画像読み取りを使用し、コンテキスト圧縮にも対応します。基本的な性能のテストや比較に役立ちます。',
  'inUse': '新しいタスクの既定',
  'noDescription': '説明はありません。',
  'brokenBadge': '読み込みに失敗',
  'switchRefused': '{name} に切り替えられませんでした: {reason}',
  advancedSettings: '詳細設定',
  enableChat: 'チャットモードを有効にする',
  chatHint: '有効にすると、新しいタスクでチャットモードを選べます。',
  chatDefaultHint: 'チャットモードを無効にするには、先に別のモードを既定に設定してください。',
  chatSaveError: 'チャットモードの設定を保存できませんでした。再試行してください。',
  legacyEnabled: 'レガシーモード（旧標準モード）を有効にする',
  legacyHint: '有効にすると、新しいタスクでレガシーモードを選べます。',
  chooseMode: 'モードを選択',
  legacySaveError: 'レガシーモードの設定を保存できませんでした。再試行してください。',
  modePrompt: 'カスタムセッションモードの作成を手伝ってください。',
  pluginPrompt: 'DSH プラグインの作成を手伝ってください。',
  'close': '閉じる',
  creatorDraft: 'エージェントにセッションモードの作成を依頼',
  'createPlugin': 'エージェントにプラグインを作成してもらう',
  createPluginDescription: 'エージェントモードで DSH プラグインを作成',
  createPluginChecking: 'エージェントモードが利用可能か確認しています',
  'createPluginUnavailable': '一時的に利用できません。このメニューを開き直して再試行してください',
  createPluginMissing: 'この構成ではエージェントモードを利用できません',
} satisfies Record<keyof typeof en, string>

/** Spanish dictionary, checked against the English keys. */
export const es = {
  ...guideEs,
  builtInGroup: 'Incorporado', customGroup: 'personalizado',
  sectionIntro: 'Elija el modo predeterminado para tareas nuevas. Si hay varios modos disponibles, puede cambiar de modo antes de enviar el primer mensaje.',

  seatHint: 'Elija el modo de la nueva tarea',
  composerSeatHint: 'Elija el modo para continuar la tarea',
  composerSeatLabel: 'Modo de sesión: {name}',
  composerNoticeTitle: 'Puede cambiar de modo antes de iniciar la conversación',
  composerNoticeBody: 'Elija el modo agente para escribir código, redactar documentos o analizar datos. Use el modo chat para hacer preguntas y buscar en la web.',
  headerHint: 'Modo elegido al iniciar esta tarea',
  nav: 'Modos de sesión',

  setDefault: 'Establecer como nueva tarea predeterminada',
  view: 'Ver configuración',

  presetStandardName: 'Modo clásico',
  presetStandardDescription: 'El agente llama directamente a las herramientas para buscar, editar archivos y ejecutar comandos. Úselo si necesita llamadas directas.',
  presetChatName: 'Modo chat',
  presetChatDescription:
    'Una conversación parecida a la de DeepSeek en la web. El agente busca en la web y lee enlaces cuando hace falta; no lee ni modifica archivos ni ejecuta comandos.',
  presetAgentName: 'Modo agente',
  presetAgentDescription: 'Escriba código, redacte documentos y analice datos. Si activa el uso de la computadora, el agente podrá utilizar las aplicaciones que autorice.',
  presetMinimalName: 'modo mínimo',
  presetMinimalDescription:
    'El agente utiliza un terminal y lectura de imágenes, con compactación de contexto. Útil para probar y comparar su rendimiento básico.',

  inUse: 'Nueva tarea predeterminada',

  noDescription: 'Sin descripción.',
  brokenBadge: 'No se pudo cargar',

  switchRefused: 'No se pudo cambiar a {name}: {reason}',
  advancedSettings: 'Configuración avanzada',
  enableChat: 'Activar el modo chat',
  chatHint: 'Al activarlo, podrá elegir el modo chat para las tareas nuevas.',
  chatDefaultHint: 'Elija otro modo predeterminado antes de desactivar el modo chat.',
  chatSaveError: 'No se pudo guardar la configuración del modo chat. Inténtelo de nuevo.',
  legacyEnabled: 'Activar el modo clásico (antes Modo estándar)',
  legacyHint: 'Al activarlo, podrá elegir el modo clásico para las tareas nuevas.',
  chooseMode: 'Elegir modo',
  legacySaveError: 'No se pudo guardar la configuración del modo clásico. Inténtelo de nuevo.',
  modePrompt: 'Ayúdame a crear un modo de sesión personalizado.',
  pluginPrompt: 'Ayúdame a crear un complemento de DSH.',

  close: 'Cerrar',

  creatorDraft: 'Deje que el agente cree un modo de sesión',
  createPlugin: 'Deje que el agente cree un complemento',
  createPluginDescription: 'Cree un complemento de DSH en el modo agente',
  createPluginChecking: 'Comprobando la disponibilidad del modo agente',
  createPluginUnavailable: 'Temporalmente no disponible. Vuelve a abrir este menú para volver a intentarlo.',
  createPluginMissing: 'El modo agente no está disponible en esta configuración',
} satisfies Record<keyof typeof en, string>

/** French dictionary, checked against the English keys. */
export const fr = {
  ...guideFr,
  builtInGroup: 'Intégré', customGroup: 'Personnalisé',
  sectionIntro: 'Choisissez le mode par défaut des nouvelles tâches. Si plusieurs modes sont disponibles, vous pouvez en changer avant d’envoyer le premier message.',

  seatHint: 'Choisir le mode de la nouvelle tâche',
  composerSeatHint: 'Choisir le mode pour poursuivre la tâche',
  composerSeatLabel: 'Mode de session : {name}',
  composerNoticeTitle: 'Vous pouvez changer de mode avant de commencer la conversation',
  composerNoticeBody: 'Choisissez le mode agent pour écrire du code, rédiger des documents ou analyser des données. Utilisez le mode discussion pour poser des questions et faire des recherches en ligne.',
  headerHint: 'Mode choisi au début de cette tâche',
  nav: 'Modes de session',

  setDefault: 'Définir comme nouvelle tâche par défaut',
  view: 'Afficher la configuration',

  presetStandardName: 'Mode classique',
  presetStandardDescription: 'L’agent appelle directement les outils pour chercher, modifier des fichiers et exécuter des commandes. Ce mode convient aux tâches qui nécessitent des appels directs.',
  presetChatName: 'Mode discussion',
  presetChatDescription:
    "Une conversation proche de celle de DeepSeek sur le web. L'agent recherche sur le web et lit des liens au besoin ; il ne lit ni ne modifie de fichiers et n'exécute aucune commande.",
  presetAgentName: 'Mode agent',
  presetAgentDescription: 'Écrivez du code, rédigez des documents et analysez des données. Si vous activez l’utilisation de l’ordinateur, l’agent peut utiliser les applications que vous autorisez.',
  presetMinimalName: 'Mode minimal',
  presetMinimalDescription:
    "L'agent utilise un terminal et une lecture d'image, avec compactage du contexte. Utile pour tester et comparer ses performances de base.",

  inUse: 'Nouvelle tâche par défaut',

  noDescription: 'Aucune description.',
  brokenBadge: 'Échec du chargement',

  switchRefused: 'Impossible de passer à {name} : {reason}',
  advancedSettings: 'Paramètres avancés',
  enableChat: 'Activer le mode discussion',
  chatHint: 'Une fois cette option activée, vous pouvez choisir le mode discussion pour les nouvelles tâches.',
  chatDefaultHint: 'Choisissez un autre mode par défaut avant de désactiver le mode discussion.',
  chatSaveError: 'Impossible d’enregistrer le réglage du mode discussion. Réessayez.',
  legacyEnabled: 'Activer le mode classique (anciennement Mode standard)',
  legacyHint: 'Une fois cette option activée, vous pouvez choisir le mode classique pour les nouvelles tâches.',
  chooseMode: 'Choisir un mode',
  legacySaveError: 'Impossible d’enregistrer le réglage du mode classique. Réessayez.',
  modePrompt: 'Aide-moi à créer un mode de session personnalisé.',
  pluginPrompt: 'Aide-moi à créer un plugin DSH.',

  close: 'Fermer',

  creatorDraft: 'Demander à l’agent de créer un mode de session',
  createPlugin: "Laissez l'agent créer un plugin",
  createPluginDescription: 'Créer un plugin DSH en mode agent',
  createPluginChecking: 'Vérification de la disponibilité du mode agent',
  createPluginUnavailable: 'Temporairement indisponible. Rouvrez ce menu pour réessayer',
  createPluginMissing: 'Le mode agent est indisponible dans cette configuration',
} satisfies Record<keyof typeof en, string>

/** German dictionary, checked against the English keys. */
export const de = {
  ...guideDe,
  builtInGroup: 'Eingebaut', customGroup: 'Benutzerdefiniert',
  sectionIntro: 'Wählen Sie den Standard für neue Aufgaben. Wenn mehrere Modi verfügbar sind, können Sie vor der ersten Nachricht den Modus wechseln.',

  seatHint: 'Modus für die neue Aufgabe wählen',
  composerSeatHint: 'Modus zum Fortsetzen der Aufgabe wählen',
  composerSeatLabel: 'Sitzungsmodus: {name}',
  composerNoticeTitle: 'Sie können den Modus wechseln, bevor Sie die Unterhaltung beginnen',
  composerNoticeBody: 'Wählen Sie den Agentenmodus, um Code zu schreiben, Dokumente zu erstellen oder Daten zu analysieren. Für Fragen und Websuchen wählen Sie den Chatmodus.',
  headerHint: 'Beim Start der Aufgabe gewählter Modus',
  nav: 'Sitzungsmodi',

  setDefault: 'Als Standard für neue Aufgabe festlegen',
  view: 'Konfiguration anzeigen',

  presetStandardName: 'Klassischer Modus',
  presetStandardDescription: 'Der Agent ruft Werkzeuge direkt auf, um zu suchen, Dateien zu bearbeiten und Befehle auszuführen. Für Abläufe, die direkte Aufrufe benötigen.',
  presetChatName: 'Chatmodus',
  presetChatDescription:
    'Eine Unterhaltung ähnlich wie mit DeepSeek im Web. Der Agent sucht bei Bedarf im Web und liest Links; er liest und ändert keine Dateien und führt keine Befehle aus.',
  presetAgentName: 'Agentenmodus',
  presetAgentDescription: 'Schreiben Sie Code, erstellen Sie Dokumente und analysieren Sie Daten. Bei aktivierter Computernutzung kann der Agent freigegebene Apps bedienen.',
  presetMinimalName: 'Minimalmodus',
  presetMinimalDescription:
    'Der Agent verwendet ein Terminal und das Lesen von Bildern mit Kontextkomprimierung. Nützlich zum Testen und Vergleichen der Grundleistung.',

  inUse: 'Neuer Aufgabenstandard',

  noDescription: 'Keine Beschreibung.',
  brokenBadge: 'Laden fehlgeschlagen',

  switchRefused: 'Konnte nicht zu {name} wechseln: {reason}',
  advancedSettings: 'Erweiterte Einstellungen',
  enableChat: 'Chatmodus aktivieren',
  chatHint: 'Nach der Aktivierung können Sie den Chatmodus für neue Aufgaben auswählen.',
  chatDefaultHint: 'Wählen Sie einen anderen Standardmodus, bevor Sie den Chatmodus deaktivieren.',
  chatSaveError: 'Die Einstellung für den Chatmodus konnte nicht gespeichert werden. Versuchen Sie es erneut.',
  legacyEnabled: 'Klassischen Modus aktivieren (zuvor Standardmodus)',
  legacyHint: 'Nach der Aktivierung können Sie für neue Aufgaben den klassischen Modus auswählen.',
  chooseMode: 'Modus wählen',
  legacySaveError: 'Der klassische Modus konnte nicht gespeichert werden. Versuchen Sie es erneut.',
  modePrompt: 'Hilf mir, einen eigenen Sitzungsmodus zu erstellen.',
  pluginPrompt: 'Hilf mir, ein DSH-Plugin zu erstellen.',

  close: 'Schließen',

  creatorDraft: 'Sitzungsmodus vom Agenten erstellen lassen',
  createPlugin: 'Lassen Sie den Agenten ein Plugin erstellen',
  createPluginDescription: 'Ein DSH-Plugin im Agentenmodus erstellen',
  createPluginChecking: 'Verfügbarkeit des Agentenmodus wird geprüft',
  createPluginUnavailable: 'Vorübergehend nicht verfügbar. Öffnen Sie dieses Menü erneut, um es erneut zu versuchen',
  createPluginMissing: 'Der Agentenmodus ist in dieser Konfiguration nicht verfügbar',
} satisfies Record<keyof typeof en, string>

/** Russian dictionary, checked against the English keys. */
export const ru = {
  ...guideRu,
  builtInGroup: 'Встроенный', customGroup: 'Пользовательский',
  sectionIntro: 'Выберите режим по умолчанию для новых задач. Если доступно несколько режимов, их можно переключать до отправки первого сообщения.',

  seatHint: 'Выберите режим новой задачи',
  composerSeatHint: 'Выберите режим для продолжения задачи',
  composerSeatLabel: 'Режим сеанса: {name}',
  composerNoticeTitle: 'Перед началом диалога можно сменить режим',
  composerNoticeBody: 'Для написания кода, создания документов и анализа данных выберите режим агента. Для вопросов и поиска в интернете используйте режим чата.',
  headerHint: 'Режим, выбранный в начале задачи',
  nav: 'Режимы сеанса',

  setDefault: 'Сделать по умолчанию для новых задач',
  view: 'Посмотреть конфигурацию',

  presetStandardName: 'Классический режим',
  presetStandardDescription: 'Агент напрямую вызывает инструменты для поиска, изменения файлов и выполнения команд. Подходит для задач, требующих прямых вызовов.',
  presetChatName: 'Режим чата',
  presetChatDescription:
    'Диалог, близкий к веб-версии DeepSeek. Агент при необходимости ищет в интернете и читает ссылки; он не читает и не изменяет файлы и не выполняет команды.',
  presetAgentName: 'Режим агента',
  presetAgentDescription: 'Пишите код, создавайте документы и анализируйте данные. Если включить Computer Use, агент сможет работать в приложениях, к которым вы разрешите доступ.',
  presetMinimalName: 'Минимальный режим',
  presetMinimalDescription:
    'Агент использует терминал и чтение изображений, а также поддерживает сжатие контекста. Полезно для тестирования и сравнения его базовой производительности.',

  inUse: 'По умолчанию для новых задач',

  noDescription: 'Нет описания.',
  brokenBadge: 'Не удалось загрузить',

  switchRefused: 'Не удалось переключиться на {name}: {reason}',
  advancedSettings: 'Дополнительные настройки',
  enableChat: 'Включить режим чата',
  chatHint: 'После включения режим чата можно выбрать для новых задач.',
  chatDefaultHint: 'Перед отключением режима чата выберите другой режим по умолчанию.',
  chatSaveError: 'Не удалось сохранить настройку режима чата. Повторите попытку.',
  legacyEnabled: 'Включить классический режим (ранее «Стандартный режим»)',
  legacyHint: 'После включения классический режим можно выбрать для новых задач.',
  chooseMode: 'Выберите режим',
  legacySaveError: 'Не удалось сохранить настройку классического режима. Повторите попытку.',
  modePrompt: 'Помоги мне создать собственный режим сеанса.',
  pluginPrompt: 'Помоги мне создать плагин DSH.',

  close: 'Закрыть',

  creatorDraft: 'Создать режим сеанса с помощью агента',
  createPlugin: 'Создать плагин с помощью агента',
  createPluginDescription: 'Создать плагин DSH в режиме агента',
  createPluginChecking: 'Проверка доступности режима агента',
  createPluginUnavailable: 'Временно недоступно. Откройте это меню еще раз, чтобы повторить попытку',
  createPluginMissing: 'Режим агента недоступен в этой конфигурации',
} satisfies Record<keyof typeof en, string>

/** Portuguese dictionary, checked against the English keys. */
export const pt = {
  ...guidePt,
  builtInGroup: 'Integrado', customGroup: 'Personalizado',
  sectionIntro: 'Escolha o modo padrão para novas tarefas. Se houver vários modos disponíveis, você pode mudar de modo antes de enviar a primeira mensagem.',

  seatHint: 'Escolha o modo para a nova tarefa',
  composerSeatHint: 'Escolha o modo para continuar esta tarefa',
  composerSeatLabel: 'Modo de sessão: {name}',
  composerNoticeTitle: 'Você pode trocar de modo antes de começar a conversa',
  composerNoticeBody: 'Escolha o modo agente para escrever código, criar documentos ou analisar dados. Use o modo de conversa para perguntas e pesquisas na web.',
  headerHint: 'Modo escolhido no início da tarefa',
  nav: 'Modos de sessão',

  setDefault: 'Definir como nova tarefa padrão',
  view: 'Ver configuração',

  presetStandardName: 'Modo clássico',
  presetStandardDescription: 'O agente chama ferramentas diretamente para pesquisar, editar arquivos e executar comandos. Use quando seu fluxo de trabalho exigir chamadas diretas.',
  presetChatName: 'Modo de conversa',
  presetChatDescription:
    'Uma conversa parecida com a do DeepSeek na web. O agente pesquisa na web e lê links quando necessário; ele não lê nem altera arquivos e não executa comandos.',
  presetAgentName: 'Modo agente',
  presetAgentDescription: 'Escreva código, crie documentos e analise dados. Se você ativar o uso do computador, o agente poderá usar os aplicativos que você autorizar.',
  presetMinimalName: 'Modo mínimo',
  presetMinimalDescription:
    'O agente utiliza terminal e leitura de imagens, com compactação de contexto. Útil para testar e comparar seu desempenho básico.',

  inUse: 'Novo padrão de tarefa',

  noDescription: 'Nenhuma descrição.',
  brokenBadge: 'Falha ao carregar',

  switchRefused: 'Não foi possível mudar para {name}: {reason}',
  advancedSettings: 'Configurações avançadas',
  enableChat: 'Ativar modo de conversa',
  chatHint: 'Quando ativado, você pode escolher o modo de conversa para novas tarefas.',
  chatDefaultHint: 'Escolha outro modo padrão antes de desativar o modo de conversa.',
  chatSaveError: 'Não foi possível salvar a configuração do modo de conversa. Tente novamente.',
  legacyEnabled: 'Ativar modo clássico (antes Modo padrão)',
  legacyHint: 'Quando ativado, você pode escolher o modo clássico para novas tarefas.',
  chooseMode: 'Escolher modo',
  legacySaveError: 'Não foi possível salvar a configuração do modo clássico. Tente novamente.',
  modePrompt: 'Ajude-me a criar um modo de sessão personalizado.',
  pluginPrompt: 'Ajude-me a criar um plugin do DSH.',

  close: 'Fechar',

  creatorDraft: 'Deixe o agente criar um modo de sessão',
  createPlugin: 'Deixe o agente criar um plugin',
  createPluginDescription: 'Crie um plugin do DSH no modo agente',
  createPluginChecking: 'Verificando a disponibilidade do modo agente',
  createPluginUnavailable: 'Temporariamente indisponível. Reabra este menu para tentar novamente',
  createPluginMissing: 'O modo agente não está disponível nesta configuração',
} satisfies Record<keyof typeof en, string>
