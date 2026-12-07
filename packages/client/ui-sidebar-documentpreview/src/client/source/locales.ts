/** Locale-owned source preview controls and CodeMirror search phrases. */
import type {} from '@deepseek-ai/dsh-client-ui-slots/client'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** New file preview editor controls and its General settings switch. */
    sidebarSourcePreview: keyof typeof zh
  }
}

/** Simplified Chinese dictionary and key source. */
export const zh = {
  editor: '代码',
  loading: '文档渲染中...',
  copy: '复制',
  copied: '已复制',
  copyFailed: '复制失败，请重试',
  search: '在文件中查找',
  find: '查找',
  next: '下一处',
  previous: '上一处',
  all: '选择全部匹配项',
  matchCase: '区分大小写',
  regexp: '正则表达式',
  wholeWord: '整词匹配',
  close: '关闭查找',
  currentMatch: '当前匹配项',
  onLine: '行号',
  partial: '搜索仅包含已加载内容',
  highlightFailed: '语法高亮加载失败',
  selectionLimited: '仅选中了前 {count} 个匹配项。',
  'settings.title': '启用新版文件预览',
  'settings.error': '无法保存此设置，请重试。',
}

/** English dictionary with the same keys. */
export const en = {
  editor: 'Code',
  loading: 'Rendering document...',
  copy: 'Copy',
  copied: 'Copied',
  copyFailed: 'Copy failed. Try again.',
  search: 'Find in file',
  find: 'Find',
  next: 'Next',
  previous: 'Previous',
  all: 'Select all matches',
  matchCase: 'Match case',
  regexp: 'Regular expression',
  wholeWord: 'Whole word',
  close: 'Close search',
  currentMatch: 'Current match',
  onLine: 'On line',
  partial: 'Search includes loaded content only',
  highlightFailed: 'Syntax highlighting failed to load.',
  selectionLimited: 'Selected the first {count} matches only.',
  'settings.title': 'Enable new file preview',
  'settings.error': "Couldn't save this setting. Try again.",
} satisfies Record<keyof typeof zh, string>

/** Japanese copy, checked against the English keys. */
export const ja = {
  'editor': 'コード',
  'loading': 'ドキュメントを描画中...',
  'copy': 'コピー',
  'copied': 'コピーしました',
  'copyFailed': 'コピーに失敗しました。もう一度お試しください。',
  'search': 'ファイル内を検索',
  'find': '検索',
  'next': '次へ',
  'previous': '前へ',
  'all': 'すべての一致箇所を選択',
  'matchCase': '大文字と小文字を区別',
  'regexp': '正規表現',
  'wholeWord': '単語単位で検索',
  'close': '検索を閉じる',
  'currentMatch': '現在の一致箇所',
  'onLine': '行番号',
  'partial': '読み込み済みの内容のみを検索します',
  'highlightFailed': '構文ハイライトの読み込みに失敗しました。',
  'selectionLimited': '最初の {count} 件の一致のみを選択しました。',
  'settings.title': 'ファイルプレビューの新バージョンを有効にする',
  'settings.error': 'この設定を保存できませんでした。もう一度お試しください。',
} satisfies Record<keyof typeof en, string>

/** Spanish dictionary, checked against the English keys. */
export const es = {
  editor: 'Código',
  loading: 'Representando el documento...',
  copy: 'Copiar',
  copied: 'Copiado',
  copyFailed: 'Error al copiar. Inténtelo de nuevo.',
  search: 'Buscar en el archivo',
  find: 'Buscar',
  next: 'Siguiente',
  previous: 'Anterior',
  all: 'Seleccionar todas las coincidencias',
  matchCase: 'Coincidir mayúsculas y minúsculas',
  regexp: 'Expresión regular',
  wholeWord: 'Solo palabras completas',
  close: 'Cerrar búsqueda',
  currentMatch: 'Coincidencia actual',
  onLine: 'En la línea',
  partial: 'La búsqueda solo incluye el contenido cargado',
  highlightFailed: 'No se pudo cargar el resaltado de sintaxis.',
  selectionLimited: 'Solo se seleccionaron las primeras {count} coincidencias.',
  'settings.title': 'Habilitar la nueva vista previa de archivos',
  'settings.error': 'No se pudo guardar esta configuración. Inténtelo de nuevo.',
} satisfies Record<keyof typeof en, string>

/** French dictionary, checked against the English keys. */
export const fr = {
  editor: 'Code',
  loading: 'Rendu du document...',
  copy: 'Copier',
  copied: 'Copié',
  copyFailed: 'Échec de la copie. Réessayez.',
  search: 'Rechercher dans le fichier',
  find: 'Rechercher',
  next: 'Suivant',
  previous: 'Précédent',
  all: 'Sélectionner toutes les correspondances',
  matchCase: 'Respecter la casse',
  regexp: 'Expression régulière',
  wholeWord: 'Mot entier',
  close: 'Fermer la recherche',
  currentMatch: 'Correspondance actuelle',
  onLine: 'À la ligne',
  partial: 'La recherche porte uniquement sur le contenu chargé',
  highlightFailed: 'Impossible de charger la coloration syntaxique.',
  selectionLimited: 'Seules les {count} premières correspondances ont été sélectionnées.',
  'settings.title': 'Activer le nouvel aperçu des fichiers',
  'settings.error': "Impossible d'enregistrer ce paramètre. Réessayez.",
} satisfies Record<keyof typeof en, string>

/** German dictionary, checked against the English keys. */
export const de = {
  editor: 'Code',
  loading: 'Dokument wird gerendert...',
  copy: 'Kopieren',
  copied: 'Kopiert',
  copyFailed: 'Kopieren fehlgeschlagen. Versuchen Sie es erneut.',
  search: 'In Datei suchen',
  find: 'Suchen',
  next: 'Nächste',
  previous: 'Vorherige',
  all: 'Alle Übereinstimmungen auswählen',
  matchCase: 'Groß- und Kleinschreibung beachten',
  regexp: 'Regulärer Ausdruck',
  wholeWord: 'Nur ganzes Wort suchen',
  close: 'Suche schließen',
  currentMatch: 'Aktuelle Übereinstimmung',
  onLine: 'In Zeile',
  partial: 'Die Suche umfasst nur geladene Inhalte',
  highlightFailed: 'Syntaxhervorhebung konnte nicht geladen werden.',
  selectionLimited: 'Nur die ersten {count} Treffer wurden ausgewählt.',
  'settings.title': 'Neue Dateivorschau aktivieren',
  'settings.error': 'Diese Einstellung konnte nicht gespeichert werden. Versuchen Sie es erneut.',
} satisfies Record<keyof typeof en, string>

/** Russian dictionary, checked against the English keys. */
export const ru = {
  editor: 'Код',
  loading: 'Отрисовка документа...',
  copy: 'Копировать',
  copied: 'Скопировано',
  copyFailed: 'Не удалось скопировать. Повторите попытку.',
  search: 'Найти в файле',
  find: 'Найти',
  next: 'Следующее',
  previous: 'Предыдущее',
  all: 'Выделить все совпадения',
  matchCase: 'С учетом регистра',
  regexp: 'Регулярное выражение',
  wholeWord: 'Слово целиком',
  close: 'Закрыть поиск',
  currentMatch: 'Текущее совпадение',
  onLine: 'В строке',
  partial: 'Поиск выполняется только по загруженному содержимому',
  highlightFailed: 'Не удалось загрузить подсветку синтаксиса.',
  selectionLimited: 'Выбраны только первые {count} совпадений.',
  'settings.title': 'Включить новый предпросмотр файлов',
  'settings.error': 'Не удалось сохранить этот параметр. Повторите попытку.',
} satisfies Record<keyof typeof en, string>

/** Portuguese dictionary, checked against the English keys. */
export const pt = {
  editor: 'Código',
  loading: 'Renderizando documento...',
  copy: 'Copiar',
  copied: 'Copiado',
  copyFailed: 'Falha ao copiar. Tente novamente.',
  search: 'Localizar no arquivo',
  find: 'Localizar',
  next: 'Próximo',
  previous: 'Anterior',
  all: 'Selecionar todas as correspondências',
  matchCase: 'Diferenciar maiúsculas de minúsculas',
  regexp: 'Expressão regular',
  wholeWord: 'Palavra inteira',
  close: 'Fechar pesquisa',
  currentMatch: 'Correspondência atual',
  onLine: 'Na linha',
  partial: 'A pesquisa inclui apenas o conteúdo carregado',
  highlightFailed: 'Falha ao carregar o realce de sintaxe.',
  selectionLimited: 'Apenas as primeiras {count} correspondências foram selecionadas.',
  'settings.title': 'Ativar a nova visualização de arquivos',
  'settings.error': 'Não foi possível salvar esta configuração. Tente novamente.',
} satisfies Record<keyof typeof en, string>
