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
  missingDirectory: '{path} 不存在或不是目录。请输入其他目录路径',
  nodeNotFound: '在 {host} 上未找到 Node.js。请安装受支持的 Node.js 版本，或配置远程可执行文件的路径',
  nodeUnsupported: '{host} 上的 Node.js 版本不受支持。请安装受支持的版本，或配置其可执行文件的路径',
  sshDependencyMissing: '缺少 SSH 或 Node.js 依赖项。请检查本机的 OpenSSH 客户端和 {host} 上的 Node.js 安装',
  sshHostKeyUntrusted: '{host} 的 SSH 主机密钥不受信任。请验证该密钥，然后将其添加到 known_hosts 或在 SSH 设置中固定该密钥',
  daemonIncompatible: '{host} 上的环境守护进程不兼容。请检查守护进程的版本和配置的路径',
  bootstrapFailed: '{host} 上的环境守护进程启动失败。请检查 SSH 连接和守护进程路径的访问权限',
  directoryReadFailed: '无法读取 {host} 上的 {path}。请检查 SSH 连接和目录权限',
  switchFailed: '无法使用 {host}。请确认该执行环境仍可用，然后重试',
  localFailed: '无法切回本机。{message}',
  localUnavailable: '无法切回本机。Host 无法记录工具调用的运行位置。',
  refusedUse: '无法使用 {host}，且该会话无法更改工具调用的运行位置。请新建会话以选择执行环境。',
  refusedLocal: '无法切回本机。该会话无法更改工具调用的运行位置。请新建会话。',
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
  missingDirectory: '{path} is missing or is not a directory. Enter a different directory path.',
  nodeNotFound: 'Node.js was not found on {host}. Install a supported Node.js version or configure the remote executable path.',
  nodeUnsupported: 'The Node.js version on {host} is unsupported. Install a supported version or configure its executable path.',
  sshDependencyMissing: 'An SSH or Node.js dependency is missing. Check the local OpenSSH client and the Node.js installation on {host}.',
  sshHostKeyUntrusted: 'The SSH host key for {host} is untrusted. Verify the key and add it to known_hosts or pin it in the SSH settings.',
  daemonIncompatible: 'The environment daemon on {host} is incompatible. Check the daemon version and configured path.',
  bootstrapFailed: 'The environment daemon failed to start on {host}. Check the SSH connection and permissions for the daemon path.',
  directoryReadFailed: 'Couldn’t read {path} on {host}. Check the SSH connection and directory permissions.',
  switchFailed: 'Couldn’t use {host}. Check that the environment is still available and try again.',
  localFailed: 'Couldn’t return to the local machine. {message}',
  localUnavailable: 'Couldn’t return to the local machine. This Host can’t record where tool calls run.',
  refusedUse: 'Couldn’t use {host}, and this Session can’t change where its tool calls run. Start a new Session to choose an execution environment.',
  refusedLocal: 'Couldn’t return to the local machine. This Session can’t change where its tool calls run. Start a new Session.',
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
  missingDirectory: '{path} が存在しないか、ディレクトリではありません。別のディレクトリのパスを入力してください。',
  nodeNotFound: '{host} に Node.js が見つかりませんでした。対応バージョンの Node.js をインストールするか、リモートの実行ファイルのパスを設定してください。',
  nodeUnsupported: '{host} の Node.js のバージョンはサポートされていません。対応バージョンをインストールするか、その実行ファイルのパスを設定してください。',
  sshDependencyMissing: 'SSH または Node.js の依存関係が不足しています。ローカルの OpenSSH クライアントと {host} の Node.js のインストールを確認してください。',
  sshHostKeyUntrusted: '{host} の SSH ホスト鍵は信頼されていません。鍵を検証し、known_hosts に追加するか SSH 設定で固定してください。',
  daemonIncompatible: '{host} の環境デーモンに互換性がありません。デーモンのバージョンと設定されているパスを確認してください。',
  bootstrapFailed: '{host} の環境デーモンを起動できませんでした。SSH 接続とデーモンのパスへのアクセス権を確認してください。',
  directoryReadFailed: '{host} の {path} を読み取れませんでした。SSH 接続とディレクトリのアクセス権を確認してください。',
  switchFailed: '{host} を使用できませんでした。実行環境が引き続き利用できることを確認し、もう一度お試しください。',
  localFailed: 'ローカルマシンに戻れませんでした。{message}',
  localUnavailable: 'ローカルマシンに戻れませんでした。この Host はツール呼び出しの実行場所を記録できません。',
  refusedUse: '{host} を使用できませんでした。このセッションはツール呼び出しの実行場所を変更できません。新しいセッションを開始して実行環境を選択してください。',
  refusedLocal: 'ローカルマシンに戻れませんでした。このセッションはツール呼び出しの実行場所を変更できません。新しいセッションを開始してください。',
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
  missingDirectory: '{path} no existe o no es un directorio. Introduce la ruta de otro directorio.',
  nodeNotFound: 'No se encontró Node.js en {host}. Instala una versión compatible de Node.js o configura la ruta del ejecutable remoto.',
  nodeUnsupported: 'La versión de Node.js en {host} no es compatible. Instala una versión compatible o configura la ruta de su ejecutable.',
  sshDependencyMissing: 'Falta una dependencia de SSH o Node.js. Comprueba el cliente local de OpenSSH y la instalación de Node.js en {host}.',
  sshHostKeyUntrusted: 'La clave de host SSH de {host} no es de confianza. Verifica la clave y añádela a known_hosts o fíjala en la configuración de SSH.',
  daemonIncompatible: 'El demonio del entorno en {host} no es compatible. Comprueba la versión del demonio y la ruta configurada.',
  bootstrapFailed: 'No se pudo iniciar el demonio del entorno en {host}. Comprueba la conexión SSH y los permisos de acceso a la ruta del demonio.',
  directoryReadFailed: 'No se pudo leer {path} en {host}. Comprueba la conexión SSH y los permisos del directorio.',
  switchFailed: 'No se pudo usar {host}. Comprueba que el entorno siga disponible y vuelve a intentarlo.',
  localFailed: 'No se pudo volver a la máquina local. {message}',
  localUnavailable: 'No se pudo volver a la máquina local. Este Host no puede registrar dónde se ejecutan las llamadas a herramientas.',
  refusedUse: 'No se pudo usar {host}, y esta sesión no puede cambiar dónde se ejecutan sus llamadas a herramientas. Inicia una sesión nueva para elegir un entorno de ejecución.',
  refusedLocal: 'No se pudo volver a la máquina local. Esta sesión no puede cambiar dónde se ejecutan sus llamadas a herramientas. Inicia una sesión nueva.',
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
  missingDirectory: '{path} n’existe pas ou n’est pas un répertoire. Saisissez le chemin d’un autre répertoire.',
  nodeNotFound: 'Node.js est introuvable sur {host}. Installez une version prise en charge de Node.js ou configurez le chemin de l’exécutable distant.',
  nodeUnsupported: 'La version de Node.js sur {host} n’est pas prise en charge. Installez une version prise en charge ou configurez le chemin de son exécutable.',
  sshDependencyMissing: 'Une dépendance de SSH ou de Node.js est manquante. Vérifiez le client OpenSSH local et l’installation de Node.js sur {host}.',
  sshHostKeyUntrusted: 'La clé d’hôte SSH de {host} n’est pas reconnue comme fiable. Vérifiez la clé, puis ajoutez-la à known_hosts ou épinglez-la dans les paramètres SSH.',
  daemonIncompatible: 'Le démon de l’environnement sur {host} est incompatible. Vérifiez la version du démon et le chemin configuré.',
  bootstrapFailed: 'Le démon de l’environnement n’a pas pu démarrer sur {host}. Vérifiez la connexion SSH et les droits d’accès au chemin du démon.',
  directoryReadFailed: 'Impossible de lire {path} sur {host}. Vérifiez la connexion SSH et les droits d’accès au répertoire.',
  switchFailed: 'Impossible d’utiliser {host}. Vérifiez que l’environnement est toujours disponible, puis réessayez.',
  localFailed: 'Impossible de revenir à la machine locale. {message}',
  localUnavailable: 'Impossible de revenir à la machine locale. Ce Host ne peut pas enregistrer où s’exécutent les appels d’outils.',
  refusedUse: 'Impossible d’utiliser {host}, et cette session ne peut pas changer où s’exécutent ses appels d’outils. Démarrez une nouvelle session pour choisir un environnement d’exécution.',
  refusedLocal: 'Impossible de revenir à la machine locale. Cette session ne peut pas changer où s’exécutent ses appels d’outils. Démarrez une nouvelle session.',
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
  missingDirectory: '{path} fehlt oder ist kein Verzeichnis. Gib einen anderen Verzeichnispfad ein.',
  nodeNotFound: 'Auf {host} wurde Node.js nicht gefunden. Installiere eine unterstützte Node.js-Version oder konfiguriere den Pfad zur ausführbaren Datei auf dem Host.',
  nodeUnsupported: 'Die Node.js-Version auf {host} wird nicht unterstützt. Installiere eine unterstützte Version oder konfiguriere den Pfad zu ihrer ausführbaren Datei.',
  sshDependencyMissing: 'Eine Abhängigkeit von SSH oder Node.js fehlt. Prüfe den lokalen OpenSSH-Client und die Node.js-Installation auf {host}.',
  sshHostKeyUntrusted: 'Der SSH-Hostschlüssel für {host} ist nicht vertrauenswürdig. Prüfe den Schlüssel und füge ihn zu known_hosts hinzu oder hinterlege ihn fest in den SSH-Einstellungen.',
  daemonIncompatible: 'Der Daemon der Ausführungsumgebung auf {host} ist inkompatibel. Prüfe die Version des Daemons und den konfigurierten Pfad.',
  bootstrapFailed: 'Der Daemon der Ausführungsumgebung auf {host} konnte nicht gestartet werden. Prüfe die SSH-Verbindung und die Zugriffsrechte für den Pfad zum Daemon.',
  directoryReadFailed: '{path} konnte auf {host} nicht gelesen werden. Prüfe die SSH-Verbindung und die Zugriffsrechte für das Verzeichnis.',
  switchFailed: '{host} konnte nicht verwendet werden. Prüfe, ob die Ausführungsumgebung noch verfügbar ist, und versuche es erneut.',
  localFailed: 'Die Rückkehr zum lokalen Rechner ist fehlgeschlagen. {message}',
  localUnavailable: 'Die Rückkehr zum lokalen Rechner ist fehlgeschlagen. Dieser Host kann nicht speichern, wo Werkzeugaufrufe laufen.',
  refusedUse: '{host} konnte nicht verwendet werden, und diese Sitzung kann nicht ändern, wo ihre Werkzeugaufrufe laufen. Starte eine neue Sitzung, um eine Ausführungsumgebung zu wählen.',
  refusedLocal: 'Die Rückkehr zum lokalen Rechner ist fehlgeschlagen. Diese Sitzung kann nicht ändern, wo ihre Werkzeugaufrufe laufen. Starte eine neue Sitzung.',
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
  missingDirectory: '{path} не существует или не является каталогом. Введите путь к другому каталогу.',
  nodeNotFound: 'На {host} не удалось найти Node.js. Установите поддерживаемую версию Node.js или укажите путь к исполняемому файлу на удалённом хосте.',
  nodeUnsupported: 'Версия Node.js на {host} не поддерживается. Установите поддерживаемую версию или укажите путь к её исполняемому файлу.',
  sshDependencyMissing: 'Отсутствует зависимость SSH или Node.js. Проверьте локальный клиент OpenSSH и установку Node.js на {host}.',
  sshHostKeyUntrusted: 'Ключу хоста SSH для {host} нет доверия. Проверьте ключ и добавьте его в known_hosts или закрепите его в настройках SSH.',
  daemonIncompatible: 'Демон среды выполнения на {host} несовместим. Проверьте версию демона и заданный путь.',
  bootstrapFailed: 'Не удалось запустить демон среды выполнения на {host}. Проверьте SSH-подключение и права доступа к пути демона.',
  directoryReadFailed: 'Не удалось прочитать {path} на {host}. Проверьте SSH-подключение и права доступа к каталогу.',
  switchFailed: 'Не удалось использовать {host}. Убедитесь, что среда выполнения ещё доступна, и повторите попытку.',
  localFailed: 'Не удалось вернуться на локальную машину. {message}',
  localUnavailable: 'Не удалось вернуться на локальную машину. Этот Host не может записать, где выполняются вызовы инструментов.',
  refusedUse: 'Не удалось использовать {host}, и этот сеанс не может изменить, где выполняются его вызовы инструментов. Начните новый сеанс, чтобы выбрать среду выполнения.',
  refusedLocal: 'Не удалось вернуться на локальную машину. Этот сеанс не может изменить, где выполняются его вызовы инструментов. Начните новый сеанс.',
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
  missingDirectory: '{path} não existe ou não é um diretório. Digite o caminho de outro diretório.',
  nodeNotFound: 'O Node.js não foi encontrado em {host}. Instale uma versão compatível do Node.js ou configure o caminho do executável remoto.',
  nodeUnsupported: 'A versão do Node.js em {host} não é compatível. Instale uma versão compatível ou configure o caminho do executável dessa versão.',
  sshDependencyMissing: 'Falta uma dependência do SSH ou do Node.js. Verifique o cliente OpenSSH local e a instalação do Node.js em {host}.',
  sshHostKeyUntrusted: 'A chave de host SSH de {host} não é confiável. Verifique a chave e adicione-a ao known_hosts ou fixe-a nas configurações do SSH.',
  daemonIncompatible: 'O daemon do ambiente em {host} é incompatível. Verifique a versão do daemon e o caminho configurado.',
  bootstrapFailed: 'Não foi possível iniciar o daemon do ambiente em {host}. Verifique a conexão SSH e as permissões de acesso ao caminho do daemon.',
  directoryReadFailed: 'Não foi possível ler {path} em {host}. Verifique a conexão SSH e as permissões do diretório.',
  switchFailed: 'Não foi possível usar {host}. Verifique se o ambiente ainda está disponível e tente novamente.',
  localFailed: 'Não foi possível voltar à máquina local. {message}',
  localUnavailable: 'Não foi possível voltar à máquina local. Este Host não consegue registrar onde as chamadas de ferramentas são executadas.',
  refusedUse: 'Não foi possível usar {host}, e esta sessão não pode mudar onde as suas chamadas de ferramentas são executadas. Inicie uma nova sessão para escolher um ambiente de execução.',
  refusedLocal: 'Não foi possível voltar à máquina local. Esta sessão não pode mudar onde as suas chamadas de ferramentas são executadas. Inicie uma nova sessão.',
}
