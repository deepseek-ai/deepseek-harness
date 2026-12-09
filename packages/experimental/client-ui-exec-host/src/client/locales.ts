/** Copy of the New Session execution-host option. */

/** Dictionary namespace owned by this plugin. */
export const NS = 'execHost'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Execution-host option copy. */
    execHost: ExecHostLocaleKey
  }
}

/** Simplified Chinese dictionary and key source of truth. */
export const zh = {
  label: '本机',
  current: '工具调用在 {host} 的 {cwd} 运行',
  stale: '主机已不可用',
  tipLocal: '工具调用在本机运行',
  tipHost: '工具调用在 {host} 的 {cwd} 运行。此窗口中的文件树、终端和差异仍显示本机上的项目。',
  tipStale: '工具调用在 {handle} 的 {cwd} 运行。Host 已不再列出该执行主机。',
  unreachable: '无法连接 {host}。请确认它正在运行且可访问',
  missingDirectory: '{path} 不存在或不是目录。请输入其他目录路径',
  nodeNotFound: '在 {host} 上未找到 Node.js。请安装受支持的 Node.js 版本，或将主机的 node 选项指向可执行文件',
  nodeUnsupported: '{host} 上的 Node.js 版本不受支持。请安装受支持的版本，或将主机的 node 选项指向其他可执行文件',
  sshDependencyMissing: '缺少 SSH 或 Node.js 依赖项。请检查本机的 OpenSSH 客户端和 {host} 上的 Node.js 安装',
  sshHostKeyUntrusted: '{host} 的 SSH 主机密钥不受信任。请验证该密钥，再将其添加到 known_hosts 或配置 hostKeys',
  daemonIncompatible: '{host} 上的执行主机守护进程不兼容。请升级 Harness 或该守护进程，使两端使用兼容版本，或改用其他守护进程路径',
  bootstrapFailed: '执行主机守护进程未能在 {host} 上安装或启动。请检查 SSH 连接和守护进程路径的访问权限，并确认安装目录可写',
  directoryReadFailed: '无法读取 {host} 上的 {path}。请检查执行主机是否可达以及该目录是否可读',
  hostReadFailed: '无法读取 {host} 上的主目录。请检查执行主机是否可达以及该目录是否可读',
  switchFailed: '无法使用 {host}。请确认该执行主机仍可用，然后重试',
  localFailed: '无法切回本机，请重试',
  localUnavailable: '无法切回本机。Host 无法记录工具调用的运行位置。',
  refusedUse: '无法使用 {host}，且该会话无法更改工具调用的运行位置。请新建会话以选择执行主机。',
  refusedLocal: '无法切回本机。该会话无法更改工具调用的运行位置。请新建会话。',
  invalidSelection: '无法使用 {host}。该执行主机或目录已不可用，请重新打开菜单选择',
  aliasConflict: '无法使用 {host}。某个执行主机的名称与本机别名冲突，请修改主机配置',
}

/** Every key the option translates. */
export type ExecHostLocaleKey = keyof typeof zh

/** English dictionary. */
export const en: Record<ExecHostLocaleKey, string> = {
  label: 'Local machine',
  current: 'Tool calls run on {host} in {cwd}',
  stale: 'Host no longer available',
  tipLocal: 'Tool calls run on the local machine',
  tipHost: 'Tool calls run on {host} in {cwd}. The file tree, terminals, and diffs in this window keep showing the project on the local machine.',
  tipStale: 'Tool calls run on {handle} in {cwd}. This Host no longer lists that execution host.',
  unreachable: 'Couldn’t reach {host}. Check that it is running and reachable.',
  missingDirectory: '{path} is missing or is not a directory. Enter a different directory path.',
  nodeNotFound: 'Node.js was not found on {host}. Install a supported Node.js version or point the host’s node option at an executable.',
  nodeUnsupported: 'The Node.js version on {host} is unsupported. Install a supported version or point the host’s node option at another executable.',
  sshDependencyMissing: 'An SSH or Node.js dependency is missing. Check the local OpenSSH client and the Node.js installation on {host}.',
  sshHostKeyUntrusted: 'The SSH host key for {host} is untrusted. Verify the key, then add it to known_hosts or configure hostKeys.',
  daemonIncompatible: 'The execution-host daemon on {host} is incompatible. Upgrade the Harness or the daemon so both ends use a compatible version, or choose a different daemon path.',
  bootstrapFailed: 'The execution-host daemon could not be installed or started on {host}. Check the SSH connection and permissions for the daemon path, and confirm its directory is writable.',
  directoryReadFailed: 'Couldn’t read {path} on {host}. Check that the execution host is reachable and the directory is readable.',
  hostReadFailed: 'Couldn’t read the home directory on {host}. Check that the execution host is reachable and the directory is readable.',
  switchFailed: 'Couldn’t use {host}. Check that the execution host is still available and try again.',
  localFailed: 'Couldn’t return to the local machine. Try again.',
  localUnavailable: 'Couldn’t return to the local machine. This Host can’t record where tool calls run.',
  refusedUse: 'Couldn’t use {host}, and this Session can’t change where its tool calls run. Start a new Session to choose an execution host.',
  refusedLocal: 'Couldn’t return to the local machine. This Session can’t change where its tool calls run. Start a new Session.',
  invalidSelection: 'Couldn’t use {host}. That execution host or directory is no longer available; reopen the menu and choose again.',
  aliasConflict: 'Couldn’t use {host}. An execution host name conflicts with the local machine alias; change the host configuration.',
}

/** Japanese dictionary. */
export const ja: Record<ExecHostLocaleKey, string> = {
  label: 'ローカルマシン',
  current: 'ツール呼び出しは {host} の {cwd} で実行されます',
  stale: 'ホストは利用できなくなりました',
  tipLocal: 'ツール呼び出しはローカルマシンで実行されます',
  tipHost: 'ツール呼び出しは {host} の {cwd} で実行されます。このウィンドウのファイルツリー、ターミナル、差分は引き続きローカルマシンのプロジェクトを表示します。',
  tipStale: 'ツール呼び出しは {handle} の {cwd} で実行されます。この Host の一覧にその実行ホストはもうありません。',
  unreachable: '{host} に接続できませんでした。実行中で到達可能か確認してください。',
  missingDirectory: '{path} が存在しないか、ディレクトリではありません。別のディレクトリのパスを入力してください。',
  nodeNotFound: '{host} に Node.js が見つかりませんでした。対応バージョンの Node.js をインストールするか、実行ホストの node オプションで実行ファイルを指定してください。',
  nodeUnsupported: '{host} の Node.js のバージョンはサポートされていません。対応バージョンをインストールするか、実行ホストの node オプションで別の実行ファイルを指定してください。',
  sshDependencyMissing: 'SSH または Node.js の依存関係が不足しています。ローカルの OpenSSH クライアントと {host} の Node.js のインストールを確認してください。',
  sshHostKeyUntrusted: '{host} の SSH ホスト鍵は信頼されていません。鍵を検証してから known_hosts に追加するか、hostKeys を設定してください。',
  daemonIncompatible: '{host} の実行ホストデーモンに互換性がありません。Harness またはデーモンをアップグレードして両側で互換性のあるバージョンを使用するか、別のデーモンパスを指定してください。',
  bootstrapFailed: '{host} の実行ホストデーモンをインストールまたは起動できませんでした。SSH 接続とデーモンのパスへのアクセス権を確認し、インストールディレクトリが書き込み可能であることを確認してください。',
  directoryReadFailed: '{host} の {path} を読み取れませんでした。実行ホストに到達できることと、ディレクトリが読み取り可能であることを確認してください。',
  hostReadFailed: '{host} のホームディレクトリを読み取れませんでした。実行ホストに到達できることと、ディレクトリが読み取り可能であることを確認してください。',
  switchFailed: '{host} を使用できませんでした。実行ホストが引き続き利用できることを確認し、もう一度お試しください。',
  localFailed: 'ローカルマシンに戻れませんでした。もう一度お試しください。',
  localUnavailable: 'ローカルマシンに戻れませんでした。この Host はツール呼び出しの実行場所を記録できません。',
  refusedUse: '{host} を使用できませんでした。このセッションはツール呼び出しの実行場所を変更できません。新しいセッションを開始して実行ホストを選択してください。',
  refusedLocal: 'ローカルマシンに戻れませんでした。このセッションはツール呼び出しの実行場所を変更できません。新しいセッションを開始してください。',
  invalidSelection: '{host} を使用できませんでした。その実行ホストまたはディレクトリは利用できなくなっています。メニューを開き直して選択し直してください。',
  aliasConflict: '{host} を使用できませんでした。実行ホストの名前がローカルマシンのエイリアスと競合しています。実行ホストの設定を変更してください。',
}

/** Spanish dictionary. */
export const es: Record<ExecHostLocaleKey, string> = {
  label: 'Máquina local',
  current: 'Las llamadas a herramientas se ejecutan en {host}, en {cwd}',
  stale: 'El host ya no está disponible',
  tipLocal: 'Las llamadas a herramientas se ejecutan en la máquina local',
  tipHost: 'Las llamadas a herramientas se ejecutan en {host}, en {cwd}. El árbol de archivos, las terminales y los diffs de esta ventana siguen mostrando el proyecto de la máquina local.',
  tipStale: 'Las llamadas a herramientas se ejecutan en {handle}, en {cwd}. Este Host ya no lista ese host de ejecución.',
  unreachable: 'No se pudo conectar con {host}. Comprueba que esté en ejecución y sea accesible.',
  missingDirectory: '{path} no existe o no es un directorio. Introduce la ruta de otro directorio.',
  nodeNotFound: 'No se encontró Node.js en {host}. Instala una versión compatible de Node.js o apunta la opción node del host a un ejecutable.',
  nodeUnsupported: 'La versión de Node.js en {host} no es compatible. Instala una versión compatible o apunta la opción node del host a otro ejecutable.',
  sshDependencyMissing: 'Falta una dependencia de SSH o Node.js. Comprueba el cliente local de OpenSSH y la instalación de Node.js en {host}.',
  sshHostKeyUntrusted: 'La clave de host SSH de {host} no es de confianza. Verifica la clave y luego añádela a known_hosts o configura hostKeys.',
  daemonIncompatible: 'El demonio del host de ejecución en {host} no es compatible. Actualiza el Harness o el demonio para que ambos extremos usen una versión compatible, o elige otra ruta para el demonio.',
  bootstrapFailed: 'No se pudo instalar ni iniciar el demonio del host de ejecución en {host}. Comprueba la conexión SSH y los permisos de acceso a la ruta del demonio, y confirma que se pueda escribir en el directorio de instalación.',
  directoryReadFailed: 'No se pudo leer {path} en {host}. Comprueba que el host de ejecución sea accesible y que el directorio se pueda leer.',
  hostReadFailed: 'No se pudo leer el directorio de inicio en {host}. Comprueba que el host de ejecución sea accesible y que el directorio se pueda leer.',
  switchFailed: 'No se pudo usar {host}. Comprueba que el host de ejecución siga disponible y vuelve a intentarlo.',
  localFailed: 'No se pudo volver a la máquina local. Vuelve a intentarlo.',
  localUnavailable: 'No se pudo volver a la máquina local. Este Host no puede registrar dónde se ejecutan las llamadas a herramientas.',
  refusedUse: 'No se pudo usar {host}, y esta sesión no puede cambiar dónde se ejecutan sus llamadas a herramientas. Inicia una sesión nueva para elegir un host de ejecución.',
  refusedLocal: 'No se pudo volver a la máquina local. Esta sesión no puede cambiar dónde se ejecutan sus llamadas a herramientas. Inicia una sesión nueva.',
  invalidSelection: 'No se pudo usar {host}. Ese host de ejecución o directorio ya no está disponible. Vuelve a abrir el menú y elige de nuevo.',
  aliasConflict: 'No se pudo usar {host}. El nombre de un host de ejecución entra en conflicto con el alias de la máquina local. Cambia la configuración del host.',
}

/** French dictionary. */
export const fr: Record<ExecHostLocaleKey, string> = {
  label: 'Machine locale',
  current: 'Les appels d’outils s’exécutent sur {host}, dans {cwd}',
  stale: 'Hôte indisponible',
  tipLocal: 'Les appels d’outils s’exécutent sur la machine locale',
  tipHost: 'Les appels d’outils s’exécutent sur {host}, dans {cwd}. L’arborescence, les terminaux et les diffs de cette fenêtre continuent d’afficher le projet de la machine locale.',
  tipStale: 'Les appels d’outils s’exécutent sur {handle}, dans {cwd}. Ce Host ne liste plus cet hôte d’exécution.',
  unreachable: 'Impossible de joindre {host}. Vérifiez qu’il est démarré et accessible.',
  missingDirectory: '{path} n’existe pas ou n’est pas un répertoire. Saisissez le chemin d’un autre répertoire.',
  nodeNotFound: 'Node.js est introuvable sur {host}. Installez une version prise en charge de Node.js ou pointez l’option node de l’hôte vers un exécutable.',
  nodeUnsupported: 'La version de Node.js sur {host} n’est pas prise en charge. Installez une version prise en charge ou pointez l’option node de l’hôte vers un autre exécutable.',
  sshDependencyMissing: 'Une dépendance de SSH ou de Node.js est manquante. Vérifiez le client OpenSSH local et l’installation de Node.js sur {host}.',
  sshHostKeyUntrusted: 'La clé d’hôte SSH de {host} n’est pas reconnue comme fiable. Vérifiez la clé, puis ajoutez-la à known_hosts ou configurez hostKeys.',
  daemonIncompatible: 'Le démon de l’hôte d’exécution sur {host} est incompatible. Mettez à jour le Harness ou le démon pour que les deux côtés utilisent une version compatible, ou choisissez un autre chemin pour le démon.',
  bootstrapFailed: 'Le démon de l’hôte d’exécution n’a pas pu être installé ou démarré sur {host}. Vérifiez la connexion SSH et les droits d’accès au chemin du démon, puis assurez-vous que le répertoire d’installation est accessible en écriture.',
  directoryReadFailed: 'Impossible de lire {path} sur {host}. Vérifiez que l’hôte d’exécution est joignable et que le répertoire est lisible.',
  hostReadFailed: 'Impossible de lire le répertoire personnel sur {host}. Vérifiez que l’hôte d’exécution est joignable et que le répertoire est lisible.',
  switchFailed: 'Impossible d’utiliser {host}. Vérifiez que l’hôte d’exécution est toujours disponible, puis réessayez.',
  localFailed: 'Impossible de revenir à la machine locale. Réessayez.',
  localUnavailable: 'Impossible de revenir à la machine locale. Ce Host ne peut pas enregistrer où s’exécutent les appels d’outils.',
  refusedUse: 'Impossible d’utiliser {host}, et cette session ne peut pas changer où s’exécutent ses appels d’outils. Démarrez une nouvelle session pour choisir un hôte d’exécution.',
  refusedLocal: 'Impossible de revenir à la machine locale. Cette session ne peut pas changer où s’exécutent ses appels d’outils. Démarrez une nouvelle session.',
  invalidSelection: 'Impossible d’utiliser {host}. Cet hôte d’exécution ou ce répertoire n’est plus disponible. Rouvrez le menu et choisissez à nouveau.',
  aliasConflict: 'Impossible d’utiliser {host}. Le nom d’un hôte d’exécution entre en conflit avec l’alias de la machine locale. Modifiez la configuration de l’hôte.',
}

/** German dictionary. */
export const de: Record<ExecHostLocaleKey, string> = {
  label: 'Lokaler Rechner',
  current: 'Werkzeugaufrufe laufen auf {host} in {cwd}',
  stale: 'Host nicht mehr verfügbar',
  tipLocal: 'Werkzeugaufrufe laufen auf dem lokalen Rechner',
  tipHost: 'Werkzeugaufrufe laufen auf {host} in {cwd}. Dateibaum, Terminals und Diffs in diesem Fenster zeigen weiterhin das Projekt auf dem lokalen Rechner.',
  tipStale: 'Werkzeugaufrufe laufen auf {handle} in {cwd}. Dieser Host führt diesen Ausführungshost nicht mehr auf.',
  unreachable: '{host} war nicht erreichbar. Prüfe, ob er läuft und erreichbar ist.',
  missingDirectory: '{path} fehlt oder ist kein Verzeichnis. Gib einen anderen Verzeichnispfad ein.',
  nodeNotFound: 'Auf {host} wurde Node.js nicht gefunden. Installiere eine unterstützte Node.js-Version oder setze die Option node des Hosts auf eine ausführbare Datei.',
  nodeUnsupported: 'Die Node.js-Version auf {host} wird nicht unterstützt. Installiere eine unterstützte Version oder setze die Option node des Hosts auf eine andere ausführbare Datei.',
  sshDependencyMissing: 'Eine Abhängigkeit von SSH oder Node.js fehlt. Prüfe den lokalen OpenSSH-Client und die Node.js-Installation auf {host}.',
  sshHostKeyUntrusted: 'Der SSH-Hostschlüssel für {host} ist nicht vertrauenswürdig. Prüfe den Schlüssel und füge ihn zu known_hosts hinzu oder konfiguriere hostKeys.',
  daemonIncompatible: 'Der Daemon des Ausführungshosts auf {host} ist inkompatibel. Aktualisiere das Harness oder den Daemon, damit beide Seiten eine kompatible Version verwenden, oder wähle einen anderen Pfad zum Daemon.',
  bootstrapFailed: 'Der Daemon des Ausführungshosts konnte auf {host} nicht installiert oder gestartet werden. Prüfe die SSH-Verbindung und die Zugriffsrechte für den Pfad zum Daemon und stelle sicher, dass das Installationsverzeichnis beschreibbar ist.',
  directoryReadFailed: '{path} konnte auf {host} nicht gelesen werden. Prüfe, ob der Ausführungshost erreichbar und das Verzeichnis lesbar ist.',
  hostReadFailed: 'Das Home-Verzeichnis konnte auf {host} nicht gelesen werden. Prüfe, ob der Ausführungshost erreichbar und das Verzeichnis lesbar ist.',
  switchFailed: '{host} konnte nicht verwendet werden. Prüfe, ob der Ausführungshost noch verfügbar ist, und versuche es erneut.',
  localFailed: 'Die Rückkehr zum lokalen Rechner ist fehlgeschlagen. Versuche es erneut.',
  localUnavailable: 'Die Rückkehr zum lokalen Rechner ist fehlgeschlagen. Dieser Host kann nicht speichern, wo Werkzeugaufrufe laufen.',
  refusedUse: '{host} konnte nicht verwendet werden, und diese Sitzung kann nicht ändern, wo ihre Werkzeugaufrufe laufen. Starte eine neue Sitzung, um einen Ausführungshost zu wählen.',
  refusedLocal: 'Die Rückkehr zum lokalen Rechner ist fehlgeschlagen. Diese Sitzung kann nicht ändern, wo ihre Werkzeugaufrufe laufen. Starte eine neue Sitzung.',
  invalidSelection: '{host} konnte nicht verwendet werden. Dieser Ausführungshost oder dieses Verzeichnis ist nicht mehr verfügbar. Öffne das Menü erneut und wähle erneut aus.',
  aliasConflict: '{host} konnte nicht verwendet werden. Der Name eines Ausführungshosts steht im Konflikt mit dem Alias des lokalen Rechners. Ändere die Hostkonfiguration.',
}

/** Russian dictionary. */
export const ru: Record<ExecHostLocaleKey, string> = {
  label: 'Локальная машина',
  current: 'Вызовы инструментов выполняются на {host} в {cwd}',
  stale: 'Хост больше недоступен',
  tipLocal: 'Вызовы инструментов выполняются на локальной машине',
  tipHost: 'Вызовы инструментов выполняются на {host} в {cwd}. Дерево файлов, терминалы и изменения в этом окне по-прежнему показывают проект на локальной машине.',
  tipStale: 'Вызовы инструментов выполняются на {handle} в {cwd}. Этот Host больше не показывает этот хост выполнения в списке.',
  unreachable: 'Не удалось связаться с {host}. Проверьте, что он запущен и доступен.',
  missingDirectory: '{path} не существует или не является каталогом. Введите путь к другому каталогу.',
  nodeNotFound: 'На {host} не удалось найти Node.js. Установите поддерживаемую версию Node.js или укажите в параметре node хоста путь к исполняемому файлу.',
  nodeUnsupported: 'Версия Node.js на {host} не поддерживается. Установите поддерживаемую версию или укажите в параметре node хоста путь к другому исполняемому файлу.',
  sshDependencyMissing: 'Отсутствует зависимость SSH или Node.js. Проверьте локальный клиент OpenSSH и установку Node.js на {host}.',
  sshHostKeyUntrusted: 'Ключ хоста SSH для {host} не является доверенным. Проверьте ключ, затем добавьте его в known_hosts или настройте hostKeys.',
  daemonIncompatible: 'Демон хоста выполнения на {host} несовместим. Обновите Harness или демон, чтобы обе стороны использовали совместимую версию, или укажите другой путь к демону.',
  bootstrapFailed: 'Не удалось установить или запустить демон хоста выполнения на {host}. Проверьте SSH-подключение и права доступа к пути демона, а также убедитесь, что каталог установки доступен для записи.',
  directoryReadFailed: 'Не удалось прочитать {path} на {host}. Проверьте, что хост выполнения доступен, а каталог можно прочитать.',
  hostReadFailed: 'Не удалось прочитать домашний каталог на {host}. Проверьте, что хост выполнения доступен, а каталог можно прочитать.',
  switchFailed: 'Не удалось использовать {host}. Убедитесь, что хост выполнения всё ещё доступен, и повторите попытку.',
  localFailed: 'Не удалось вернуться на локальную машину. Повторите попытку.',
  localUnavailable: 'Не удалось вернуться на локальную машину. Этот Host не может записать, где выполняются вызовы инструментов.',
  refusedUse: 'Не удалось использовать {host}, и этот сеанс не может изменить, где выполняются его вызовы инструментов. Начните новый сеанс, чтобы выбрать хост выполнения.',
  refusedLocal: 'Не удалось вернуться на локальную машину. Этот сеанс не может изменить, где выполняются его вызовы инструментов. Начните новый сеанс.',
  invalidSelection: 'Не удалось использовать {host}. Этот хост выполнения или каталог больше недоступны. Снова откройте меню и выберите другой вариант.',
  aliasConflict: 'Не удалось использовать {host}. Имя хоста выполнения конфликтует с псевдонимом локальной машины. Измените конфигурацию хоста.',
}

/** Portuguese dictionary. */
export const pt: Record<ExecHostLocaleKey, string> = {
  label: 'Máquina local',
  current: 'As chamadas de ferramentas são executadas em {host}, em {cwd}',
  stale: 'Host não está mais disponível',
  tipLocal: 'As chamadas de ferramentas são executadas na máquina local',
  tipHost: 'As chamadas de ferramentas são executadas em {host}, em {cwd}. A árvore de arquivos, os terminais e os diffs desta janela continuam mostrando o projeto na máquina local.',
  tipStale: 'As chamadas de ferramentas são executadas em {handle}, em {cwd}. Este Host não lista mais esse host de execução.',
  unreachable: 'Não foi possível alcançar {host}. Verifique se está em execução e acessível.',
  missingDirectory: '{path} não existe ou não é um diretório. Digite o caminho de outro diretório.',
  nodeNotFound: 'O Node.js não foi encontrado em {host}. Instale uma versão compatível do Node.js ou aponte a opção node do host para um executável.',
  nodeUnsupported: 'A versão do Node.js em {host} não é compatível. Instale uma versão compatível ou aponte a opção node do host para outro executável.',
  sshDependencyMissing: 'Falta uma dependência do SSH ou do Node.js. Verifique o cliente OpenSSH local e a instalação do Node.js em {host}.',
  sshHostKeyUntrusted: 'A chave de host SSH de {host} não é confiável. Verifique a chave e adicione-a ao known_hosts ou configure hostKeys.',
  daemonIncompatible: 'O daemon do host de execução em {host} é incompatível. Atualize o Harness ou o daemon para que ambos usem uma versão compatível, ou escolha outro caminho para o daemon.',
  bootstrapFailed: 'Não foi possível instalar ou iniciar o daemon do host de execução em {host}. Verifique a conexão SSH e as permissões de acesso ao caminho do daemon e confirme que o diretório de instalação permite gravação.',
  directoryReadFailed: 'Não foi possível ler {path} em {host}. Verifique se o host de execução está acessível e se o diretório pode ser lido.',
  hostReadFailed: 'Não foi possível ler o diretório inicial em {host}. Verifique se o host de execução está acessível e se o diretório pode ser lido.',
  switchFailed: 'Não foi possível usar {host}. Verifique se o host de execução ainda está disponível e tente novamente.',
  localFailed: 'Não foi possível voltar à máquina local. Tente novamente.',
  localUnavailable: 'Não foi possível voltar à máquina local. Este Host não consegue registrar onde as chamadas de ferramentas são executadas.',
  refusedUse: 'Não foi possível usar {host}, e esta sessão não pode mudar onde as suas chamadas de ferramentas são executadas. Inicie uma nova sessão para escolher um host de execução.',
  refusedLocal: 'Não foi possível voltar à máquina local. Esta sessão não pode mudar onde as suas chamadas de ferramentas são executadas. Inicie uma nova sessão.',
  invalidSelection: 'Não foi possível usar {host}. Esse host de execução ou diretório não está mais disponível. Abra o menu novamente e escolha de novo.',
  aliasConflict: 'Não foi possível usar {host}. O nome de um host de execução entra em conflito com o alias da máquina local. Altere a configuração do host.',
}
