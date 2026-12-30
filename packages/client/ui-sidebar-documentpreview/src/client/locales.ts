/**
 * `sidebarDocumentPreview` namespace dictionaries.
 *
 * The failure lines are the point of this file: a preview that cannot show a
 * page has to say which of several different things went wrong, and each one
 * suggests a different next step for the reader.
 */

/** Simplified Chinese dictionary and key-set source of truth. */
export const zh = {
  loading: '文档渲染中...',
  loadMore: '加载更多',
  changed: '文件已更新，当前显示为旧内容',
  reloadNow: '重新载入',
  reload: '重新读取文件',
  autoRefresh: '自动刷新',
  'autoRefresh.enable': '开启自动刷新',
  'autoRefresh.disable': '关闭自动刷新',
  'wrap.enable': '自动换行',
  'wrap.disable': '取消换行',
  'wrap.aria': '自动换行',
  openWith: '打开方式',
  resourceUnavailable: '文件资源服务不可用',
  rendererUnavailable: '预览器 {name} 不可用',
  unsupportedFile: '该格式文件暂时无法预览',
  'error.notFound': '文件不存在，可能已被移动或删除',
  'error.tooLarge': '单页内容超过 {limit} 上限，无法读取',
  'error.notText': '该格式文件暂时无法预览',
  'error.notRegularFile': '该路径不是普通文件，没有可显示的内容',
  'error.unavailable': '读取失败：{message}',
  retry: '重试',
} satisfies Record<string, string>

/** Text-preview dictionary key union. */
export type SidebarDocumentPreviewKey = keyof typeof zh

/** English dictionary, checked against the Chinese key set. */
export const en = {
  loading: 'Rendering document...',
  loadMore: 'Load more',
  changed: 'The file has changed, showing the previous content.',
  reloadNow: 'Reload',
  reload: 'Read the file again',
  autoRefresh: 'Auto refresh',
  'autoRefresh.enable': 'Enable auto refresh',
  'autoRefresh.disable': 'Disable auto refresh',
  'wrap.enable': 'Turn on line wrap',
  'wrap.disable': 'Turn off line wrap',
  'wrap.aria': 'Line wrap',
  openWith: 'Open with',
  resourceUnavailable: 'The file resource service is unavailable.',
  rendererUnavailable: 'The {name} preview is unavailable.',
  unsupportedFile: 'Preview is not available for this file type yet.',
  'error.notFound': 'File not found. It may have been moved or deleted.',
  'error.tooLarge': 'This page exceeds the {limit} limit and cannot be read.',
  'error.notText': 'Preview is not available for this file type yet.',
  'error.notRegularFile': 'Not a regular file, nothing to display.',
  'error.unavailable': 'Read failed: {message}',
  retry: 'Retry',
} satisfies Record<SidebarDocumentPreviewKey, string>

/** Japanese copy, checked against the English keys. */
export const ja = {
  'loading': 'ドキュメントをレンダリング中…',
  'loadMore': 'さらに読み込む',
  'changed': 'ファイルが変更されました。以前の内容を表示しています。',
  'reloadNow': '再読み込み',
  'reload': 'ファイルを再度読み込む',
  'autoRefresh': '自動更新',
  'autoRefresh.enable': '自動更新を有効にする',
  'autoRefresh.disable': '自動更新を無効にする',
  'wrap.enable': '行の折り返しをオンにする',
  'wrap.disable': '行の折り返しをオフにする',
  'wrap.aria': '行の折り返し',
  'openWith': 'アプリで開く',
  'resourceUnavailable': 'ファイルリソースサービスを利用できません。',
  'rendererUnavailable': '{name} のプレビューを利用できません。',
  'unsupportedFile': 'このファイル形式のプレビューはまだ利用できません。',
  'error.notFound': 'ファイルが見つかりません。移動または削除された可能性があります。',
  'error.tooLarge': 'このページは {limit} の上限を超えているため読み込めません。',
  'error.notText': 'このファイル形式のプレビューはまだ利用できません。',
  'error.notRegularFile': '通常のファイルではないため、表示する内容がありません。',
  'error.unavailable': '読み込みに失敗しました: {message}',
  'retry': '再試行',
} satisfies Record<keyof typeof en, string>

/** Spanish dictionary, checked against the English keys. */
export const es = {
  loading: 'Representando documento...',
  loadMore: 'Cargar más',
  changed: 'El archivo ha cambiado, mostrando el contenido anterior.',
  reloadNow: 'recargar',
  reload: 'Leer el archivo nuevamente',
  autoRefresh: 'Actualización automática',
  'autoRefresh.enable': 'Habilitar actualización automática',
  'autoRefresh.disable': 'Deshabilitar la actualización automática',
  'wrap.enable': 'Activar ajuste de línea',
  'wrap.disable': 'Desactivar ajuste de línea',
  'wrap.aria': 'Ajuste de línea',
  openWith: 'abrir con',
  resourceUnavailable: 'El servicio de recursos de archivos no está disponible.',
  rendererUnavailable: 'La vista previa de {name} no está disponible.',
  unsupportedFile: 'La vista previa aún no está disponible para este tipo de archivo.',
  'error.notFound': 'Archivo no encontrado. Es posible que se haya movido o eliminado.',
  'error.tooLarge': 'Esta página excede el límite {limit} y no se puede leer.',
  'error.notText': 'La vista previa aún no está disponible para este tipo de archivo.',
  'error.notRegularFile': 'No es un archivo normal, no hay nada que mostrar.',
  'error.unavailable': 'Error de lectura: {message}',
  retry: 'Reintentar',
} satisfies Record<keyof typeof en, string>

/** French dictionary, checked against the English keys. */
export const fr = {
  loading: 'Rendu du document...',
  loadMore: 'Charger plus',
  changed: 'Le fichier a changé, affichant le contenu précédent.',
  reloadNow: 'Recharger',
  reload: 'Relisez le fichier',
  autoRefresh: 'Actualisation automatique',
  'autoRefresh.enable': "Activer l'actualisation automatique",
  'autoRefresh.disable': "Désactiver l'actualisation automatique",
  'wrap.enable': 'Activer le retour à la ligne',
  'wrap.disable': 'Désactiver le retour à la ligne',
  'wrap.aria': 'Retour à la ligne',
  openWith: 'Ouvrir avec',
  resourceUnavailable: "Le service de ressources de fichiers n'est pas disponible.",
  rendererUnavailable: "L'aperçu {name} n'est pas disponible.",
  unsupportedFile: "L'aperçu n'est pas encore disponible pour ce type de fichier.",
  'error.notFound': 'Fichier introuvable. Il a peut-être été déplacé ou supprimé.',
  'error.tooLarge': 'Cette page dépasse la limite {limit} et ne peut pas être lue.',
  'error.notText': "L'aperçu n'est pas encore disponible pour ce type de fichier.",
  'error.notRegularFile': "Ce n'est pas un fichier normal, rien à afficher.",
  'error.unavailable': 'Échec de lecture : {message}',
  retry: 'Réessayer',
} satisfies Record<keyof typeof en, string>

/** German dictionary, checked against the English keys. */
export const de = {
  loading: 'Dokument wird gerendert...',
  loadMore: 'Mehr laden',
  changed: 'Die Datei wurde geändert und zeigt den vorherigen Inhalt an.',
  reloadNow: 'Neu laden',
  reload: 'Lesen Sie die Datei noch einmal',
  autoRefresh: 'Automatische Aktualisierung',
  'autoRefresh.enable': 'Aktivieren Sie die automatische Aktualisierung',
  'autoRefresh.disable': 'Deaktivieren Sie die automatische Aktualisierung',
  'wrap.enable': 'Aktivieren Sie den Zeilenumbruch',
  'wrap.disable': 'Schalten Sie den Zeilenumbruch aus',
  'wrap.aria': 'Zeilenumbruch',
  openWith: 'Öffnen mit',
  resourceUnavailable: 'Der Dateiressourcendienst ist nicht verfügbar.',
  rendererUnavailable: 'Die {name}-Vorschau ist nicht verfügbar.',
  unsupportedFile: 'Für diesen Dateityp ist noch keine Vorschau verfügbar.',
  'error.notFound': 'Datei nicht gefunden. Möglicherweise wurde es verschoben oder gelöscht.',
  'error.tooLarge': 'Diese Seite überschreitet das {limit}-Limit und kann nicht gelesen werden.',
  'error.notText': 'Für diesen Dateityp ist noch keine Vorschau verfügbar.',
  'error.notRegularFile': 'Keine normale Datei, nichts zum Anzeigen.',
  'error.unavailable': 'Lesen fehlgeschlagen: {message}',
  retry: 'Erneut versuchen',
} satisfies Record<keyof typeof en, string>

/** Russian dictionary, checked against the English keys. */
export const ru = {
  loading: 'Отрисовка документа…',
  loadMore: 'Загрузить еще',
  changed: 'Файл изменился, показано предыдущее содержимое.',
  reloadNow: 'Обновить',
  reload: 'Прочитать файл еще раз',
  autoRefresh: 'Автоматическое обновление',
  'autoRefresh.enable': 'Включить автоматическое обновление',
  'autoRefresh.disable': 'Отключить автоматическое обновление',
  'wrap.enable': 'Включить перенос строк',
  'wrap.disable': 'Отключить перенос строк',
  'wrap.aria': 'Перенос строк',
  openWith: 'Открыть с помощью',
  resourceUnavailable: 'Служба файловых ресурсов недоступна.',
  rendererUnavailable: 'Предпросмотр «{name}» недоступен.',
  unsupportedFile: 'Предпросмотр для этого типа файлов пока недоступен.',
  'error.notFound': 'Файл не найден. Возможно, его переместили или удалили.',
  'error.tooLarge': 'Эта страница превышает лимит {limit} и не может быть прочитана.',
  'error.notText': 'Предпросмотр для этого типа файлов пока недоступен.',
  'error.notRegularFile': 'Не обычный файл, отображать нечего.',
  'error.unavailable': 'Не удалось прочитать: {message}',
  retry: 'Повторить',
} satisfies Record<keyof typeof en, string>

/** Portuguese dictionary, checked against the English keys. */
export const pt = {
  loading: 'Renderizando documento...',
  loadMore: 'Carregar mais',
  changed: 'O arquivo foi alterado, mostrando o conteúdo anterior.',
  reloadNow: 'Recarregar',
  reload: 'Leia o arquivo novamente',
  autoRefresh: 'Atualização automática',
  'autoRefresh.enable': 'Ativar atualização automática',
  'autoRefresh.disable': 'Desativar atualização automática',
  'wrap.enable': 'Ativar quebra de linha',
  'wrap.disable': 'Desativar quebra de linha',
  'wrap.aria': 'Quebra de linha',
  openWith: 'Abrir com',
  resourceUnavailable: 'O serviço de recurso de arquivo não está disponível.',
  rendererUnavailable: 'A visualização {name} não está disponível.',
  unsupportedFile: 'A visualização ainda não está disponível para este tipo de arquivo.',
  'error.notFound': 'Arquivo não encontrado. Pode ter sido movido ou excluído.',
  'error.tooLarge': 'Esta página excede o limite de {limit} e não pode ser lida.',
  'error.notText': 'A visualização ainda não está disponível para este tipo de arquivo.',
  'error.notRegularFile': 'Não é um arquivo normal, nada para exibir.',
  'error.unavailable': 'Falha na leitura: {message}',
  retry: 'Tentar novamente',
} satisfies Record<keyof typeof en, string>
