/** Copy of the New Session execution-environment option. */

/** Dictionary namespace owned by this plugin. */
export const NS = 'environment'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Execution-environment option copy. */
    environment: EnvironmentLocaleKey
  }
}

/** Simplified Chinese dictionary and key source of truth. */
export const zh = {
  label: '本机',
  current: '工具调用在 {host} 的 {cwd} 运行',
  stale: '环境已不可用',
  tipLocal: '工具调用在本机运行',
  tipHost: '工具调用在 {host} 的 {cwd} 运行。此窗口中的文件树、终端和差异仍显示本机上的项目。',
  tipStale: '工具调用在 {handle} 的 {cwd} 运行。Host 已不再列出该环境。',
  unreachable: '无法连接 {host}。请确认它正在运行且可访问。',
  switchFailed: '无法使用 {host}。{message}',
  localFailed: '无法切回本机。{message}',
  localUnavailable: '无法切回本机。Host 无法记录工具调用的运行位置。',
  refusedUse: '无法使用 {host}，且该会话无法更改工具调用的运行位置。请新建会话以选择执行环境。',
  refusedLocal: '无法切回本机。该会话无法更改工具调用的运行位置。请新建会话。',
  'browser.title': '选择工作区目录',
  'browser.home': '主目录',
  'browser.cancel': '取消',
  'browser.open': '打开',
  'browser.editPath': '编辑路径',
  'browser.loading': '加载中…',
  'browser.truncated': '文件夹过多，仅显示开头部分。',
  'browser.showHidden': '显示隐藏文件',
}

/** Every key the option translates. */
export type EnvironmentLocaleKey = keyof typeof zh

/** English dictionary. */
export const en: Record<EnvironmentLocaleKey, string> = {
  label: 'Local machine',
  current: 'Tool calls run on {host} in {cwd}',
  stale: 'Environment no longer available',
  tipLocal: 'Tool calls run on the local machine',
  tipHost: 'Tool calls run on {host} in {cwd}. The file tree, terminals, and diffs in this window keep showing the project on the local machine.',
  tipStale: 'Tool calls run on {handle} in {cwd}. This Host no longer lists that environment.',
  unreachable: 'Couldn’t reach {host}. Check that it is running and reachable.',
  switchFailed: 'Couldn’t use {host}. {message}',
  localFailed: 'Couldn’t return to the local machine. {message}',
  localUnavailable: 'Couldn’t return to the local machine. This Host can’t record where tool calls run.',
  refusedUse: 'Couldn’t use {host}, and this Session can’t change where its tool calls run. Start a new Session to choose an execution environment.',
  refusedLocal: 'Couldn’t return to the local machine. This Session can’t change where its tool calls run. Start a new Session.',
  'browser.title': 'Select Workspace Directory',
  'browser.home': 'Home',
  'browser.cancel': 'Cancel',
  'browser.open': 'Open',
  'browser.editPath': 'Edit path',
  'browser.loading': 'Loading…',
  'browser.truncated': 'Too many folders to list; only the beginning is shown.',
  'browser.showHidden': 'Show hidden files',
}

/** Japanese dictionary. */
export const ja: Record<EnvironmentLocaleKey, string> = {
  label: 'ローカルマシン',
  current: 'ツール呼び出しは {host} の {cwd} で実行されます',
  stale: '環境は利用できなくなりました',
  tipLocal: 'ツール呼び出しはローカルマシンで実行されます',
  tipHost: 'ツール呼び出しは {host} の {cwd} で実行されます。このウィンドウのファイルツリー、ターミナル、差分は引き続きローカルマシンのプロジェクトを表示します。',
  tipStale: 'ツール呼び出しは {handle} の {cwd} で実行されます。この Host の一覧にその環境はもうありません。',
  unreachable: '{host} に接続できませんでした。実行中で到達可能か確認してください。',
  switchFailed: '{host} を使用できませんでした。{message}',
  localFailed: 'ローカルマシンに戻れませんでした。{message}',
  localUnavailable: 'ローカルマシンに戻れませんでした。この Host はツール呼び出しの実行場所を記録できません。',
  refusedUse: '{host} を使用できませんでした。このセッションはツール呼び出しの実行場所を変更できません。新しいセッションを開始して実行環境を選択してください。',
  refusedLocal: 'ローカルマシンに戻れませんでした。このセッションはツール呼び出しの実行場所を変更できません。新しいセッションを開始してください。',
  'browser.title': 'ワークスペースディレクトリを選択',
  'browser.home': 'ホーム',
  'browser.cancel': 'キャンセル',
  'browser.open': '開く',
  'browser.editPath': 'パスを編集',
  'browser.loading': '読み込み中…',
  'browser.truncated': 'フォルダが多すぎて一覧表示できません。先頭のみ表示しています。',
  'browser.showHidden': '隠しファイルを表示',
}

/** Spanish dictionary. */
export const es: Record<EnvironmentLocaleKey, string> = {
  label: 'Máquina local',
  current: 'Las llamadas a herramientas se ejecutan en {host}, en {cwd}',
  stale: 'El entorno ya no está disponible',
  tipLocal: 'Las llamadas a herramientas se ejecutan en la máquina local',
  tipHost: 'Las llamadas a herramientas se ejecutan en {host}, en {cwd}. El árbol de archivos, las terminales y los diffs de esta ventana siguen mostrando el proyecto de la máquina local.',
  tipStale: 'Las llamadas a herramientas se ejecutan en {handle}, en {cwd}. Este Host ya no lista ese entorno.',
  unreachable: 'No se pudo conectar con {host}. Comprueba que esté en ejecución y sea accesible.',
  switchFailed: 'No se pudo usar {host}. {message}',
  localFailed: 'No se pudo volver a la máquina local. {message}',
  localUnavailable: 'No se pudo volver a la máquina local. Este Host no puede registrar dónde se ejecutan las llamadas a herramientas.',
  refusedUse: 'No se pudo usar {host}, y esta sesión no puede cambiar dónde se ejecutan sus llamadas a herramientas. Inicia una sesión nueva para elegir un entorno de ejecución.',
  refusedLocal: 'No se pudo volver a la máquina local. Esta sesión no puede cambiar dónde se ejecutan sus llamadas a herramientas. Inicia una sesión nueva.',
  'browser.title': 'Seleccionar carpeta de trabajo',
  'browser.home': 'Inicio',
  'browser.cancel': 'Cancelar',
  'browser.open': 'Abrir',
  'browser.editPath': 'Editar ruta',
  'browser.loading': 'Cargando…',
  'browser.truncated': 'Hay demasiadas carpetas; solo se muestra el principio.',
  'browser.showHidden': 'Mostrar archivos ocultos',
}

/** French dictionary. */
export const fr: Record<EnvironmentLocaleKey, string> = {
  label: 'Machine locale',
  current: 'Les appels d’outils s’exécutent sur {host}, dans {cwd}',
  stale: 'Environnement indisponible',
  tipLocal: 'Les appels d’outils s’exécutent sur la machine locale',
  tipHost: 'Les appels d’outils s’exécutent sur {host}, dans {cwd}. L’arborescence, les terminaux et les diffs de cette fenêtre continuent d’afficher le projet de la machine locale.',
  tipStale: 'Les appels d’outils s’exécutent sur {handle}, dans {cwd}. Ce Host ne liste plus cet environnement.',
  unreachable: 'Impossible de joindre {host}. Vérifiez qu’il est démarré et accessible.',
  switchFailed: 'Impossible d’utiliser {host}. {message}',
  localFailed: 'Impossible de revenir à la machine locale. {message}',
  localUnavailable: 'Impossible de revenir à la machine locale. Ce Host ne peut pas enregistrer où s’exécutent les appels d’outils.',
  refusedUse: 'Impossible d’utiliser {host}, et cette session ne peut pas changer où s’exécutent ses appels d’outils. Démarrez une nouvelle session pour choisir un environnement d’exécution.',
  refusedLocal: 'Impossible de revenir à la machine locale. Cette session ne peut pas changer où s’exécutent ses appels d’outils. Démarrez une nouvelle session.',
  'browser.title': 'Choisir le dossier de travail',
  'browser.home': 'Dossier personnel',
  'browser.cancel': 'Annuler',
  'browser.open': 'Ouvrir',
  'browser.editPath': 'Modifier le chemin',
  'browser.loading': 'Chargement…',
  'browser.truncated': 'Trop de dossiers à afficher ; seul le début est affiché.',
  'browser.showHidden': 'Afficher les fichiers cachés',
}

/** German dictionary. */
export const de: Record<EnvironmentLocaleKey, string> = {
  label: 'Lokaler Rechner',
  current: 'Werkzeugaufrufe laufen auf {host} in {cwd}',
  stale: 'Umgebung nicht mehr verfügbar',
  tipLocal: 'Werkzeugaufrufe laufen auf dem lokalen Rechner',
  tipHost: 'Werkzeugaufrufe laufen auf {host} in {cwd}. Dateibaum, Terminals und Diffs in diesem Fenster zeigen weiterhin das Projekt auf dem lokalen Rechner.',
  tipStale: 'Werkzeugaufrufe laufen auf {handle} in {cwd}. Dieser Host führt diese Umgebung nicht mehr auf.',
  unreachable: '{host} war nicht erreichbar. Prüfe, ob er läuft und erreichbar ist.',
  switchFailed: '{host} konnte nicht verwendet werden. {message}',
  localFailed: 'Die Rückkehr zum lokalen Rechner ist fehlgeschlagen. {message}',
  localUnavailable: 'Die Rückkehr zum lokalen Rechner ist fehlgeschlagen. Dieser Host kann nicht speichern, wo Werkzeugaufrufe laufen.',
  refusedUse: '{host} konnte nicht verwendet werden, und diese Sitzung kann nicht ändern, wo ihre Werkzeugaufrufe laufen. Starte eine neue Sitzung, um eine Ausführungsumgebung zu wählen.',
  refusedLocal: 'Die Rückkehr zum lokalen Rechner ist fehlgeschlagen. Diese Sitzung kann nicht ändern, wo ihre Werkzeugaufrufe laufen. Starte eine neue Sitzung.',
  'browser.title': 'Arbeitsverzeichnis auswählen',
  'browser.home': 'Persönlicher Ordner',
  'browser.cancel': 'Abbrechen',
  'browser.open': 'Öffnen',
  'browser.editPath': 'Pfad bearbeiten',
  'browser.loading': 'Laden…',
  'browser.truncated': 'Zu viele Ordner; nur der Anfang wird angezeigt.',
  'browser.showHidden': 'Versteckte Dateien anzeigen',
}

/** Russian dictionary. */
export const ru: Record<EnvironmentLocaleKey, string> = {
  label: 'Локальная машина',
  current: 'Вызовы инструментов выполняются на {host} в {cwd}',
  stale: 'Среда больше недоступна',
  tipLocal: 'Вызовы инструментов выполняются на локальной машине',
  tipHost: 'Вызовы инструментов выполняются на {host} в {cwd}. Дерево файлов, терминалы и изменения в этом окне по-прежнему показывают проект на локальной машине.',
  tipStale: 'Вызовы инструментов выполняются на {handle} в {cwd}. Этот Host больше не показывает эту среду в списке.',
  unreachable: 'Не удалось связаться с {host}. Проверьте, что он запущен и доступен.',
  switchFailed: 'Не удалось использовать {host}. {message}',
  localFailed: 'Не удалось вернуться на локальную машину. {message}',
  localUnavailable: 'Не удалось вернуться на локальную машину. Этот Host не может записать, где выполняются вызовы инструментов.',
  refusedUse: 'Не удалось использовать {host}, и этот сеанс не может изменить, где выполняются его вызовы инструментов. Начните новый сеанс, чтобы выбрать среду выполнения.',
  refusedLocal: 'Не удалось вернуться на локальную машину. Этот сеанс не может изменить, где выполняются его вызовы инструментов. Начните новый сеанс.',
  'browser.title': 'Выбрать рабочую папку',
  'browser.home': 'Домашняя папка',
  'browser.cancel': 'Отмена',
  'browser.open': 'Открыть',
  'browser.editPath': 'Изменить путь',
  'browser.loading': 'Загрузка…',
  'browser.truncated': 'Папок слишком много; показана только начальная часть списка.',
  'browser.showHidden': 'Показать скрытые файлы',
}

/** Portuguese dictionary. */
export const pt: Record<EnvironmentLocaleKey, string> = {
  label: 'Máquina local',
  current: 'As chamadas de ferramentas são executadas em {host}, em {cwd}',
  stale: 'Ambiente não está mais disponível',
  tipLocal: 'As chamadas de ferramentas são executadas na máquina local',
  tipHost: 'As chamadas de ferramentas são executadas em {host}, em {cwd}. A árvore de arquivos, os terminais e os diffs desta janela continuam mostrando o projeto na máquina local.',
  tipStale: 'As chamadas de ferramentas são executadas em {handle}, em {cwd}. Este Host não lista mais esse ambiente.',
  unreachable: 'Não foi possível alcançar {host}. Verifique se está em execução e acessível.',
  switchFailed: 'Não foi possível usar {host}. {message}',
  localFailed: 'Não foi possível voltar à máquina local. {message}',
  localUnavailable: 'Não foi possível voltar à máquina local. Este Host não consegue registrar onde as chamadas de ferramentas são executadas.',
  refusedUse: 'Não foi possível usar {host}, e esta sessão não pode mudar onde as suas chamadas de ferramentas são executadas. Inicie uma nova sessão para escolher um ambiente de execução.',
  refusedLocal: 'Não foi possível voltar à máquina local. Esta sessão não pode mudar onde as suas chamadas de ferramentas são executadas. Inicie uma nova sessão.',
  'browser.title': 'Selecionar pasta de trabalho',
  'browser.home': 'Pasta pessoal',
  'browser.cancel': 'Cancelar',
  'browser.open': 'Abrir',
  'browser.editPath': 'Editar caminho',
  'browser.loading': 'Carregando…',
  'browser.truncated': 'Há pastas demais; apenas o início é exibido.',
  'browser.showHidden': 'Mostrar arquivos ocultos',
}
