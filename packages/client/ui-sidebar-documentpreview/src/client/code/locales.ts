/** Locale-owned code renderer name, controls, and CodeMirror search phrases. */
import type {} from '@deepseek-ai/dsh-client-ui-slots/client'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Code renderer name, controls, and search phrases. */
    sidebarCodePreview: keyof typeof zh
  }
}

/** Simplified Chinese dictionary and key source. */
export const zh = {
  title: '代码',
  editor: '代码',
  loading: '文档渲染中...',
  copy: '复制',
  copied: '已复制',
  copyFailed: '复制失败，请重试',
  search: '在文件中查找',
  find: '查找',
  next: '下一处',
  previous: '上一处',
  matchCase: '区分大小写',
  regexp: '正则表达式',
  wholeWord: '整词匹配',
  close: '关闭查找',
  currentMatch: '当前匹配项',
  onLine: '行号',
  matchCount: '第 {current} 项，共 {total} 项',
  noResults: '无结果',
  partial: '搜索仅包含已加载内容',
  highlightFailed: '语法高亮加载失败',
}

/** English dictionary with the same keys. */
export const en = {
  title: 'Code',
  editor: 'Code',
  loading: 'Rendering document...',
  copy: 'Copy',
  copied: 'Copied',
  copyFailed: 'Copy failed. Try again.',
  search: 'Find in file',
  find: 'Find',
  next: 'Next',
  previous: 'Previous',
  matchCase: 'Match case',
  regexp: 'Regular expression',
  wholeWord: 'Whole word',
  close: 'Close search',
  currentMatch: 'Current match',
  onLine: 'On line',
  matchCount: '{current} of {total}',
  noResults: 'No results',
  partial: 'Search includes loaded content only',
  highlightFailed: 'Syntax highlighting failed to load.',
} satisfies Record<keyof typeof zh, string>

/** Japanese copy, checked against the English keys. */
export const ja = {
  'title': 'コード',
  'editor': 'コード',
  'loading': 'ドキュメントを描画中...',
  'copy': 'コピー',
  'copied': 'コピーしました',
  'copyFailed': 'コピーに失敗しました。もう一度お試しください。',
  'search': 'ファイル内を検索',
  'find': '検索',
  'next': '次へ',
  'previous': '前へ',
  'matchCase': '大文字と小文字を区別',
  'regexp': '正規表現',
  'wholeWord': '単語単位で検索',
  'close': '検索を閉じる',
  'currentMatch': '現在の一致箇所',
  'onLine': '行番号',
  'matchCount': '{current}/{total} 件',
  'noResults': '結果なし',
  'partial': '読み込み済みの内容のみを検索します',
  'highlightFailed': '構文ハイライトの読み込みに失敗しました。',
} satisfies Record<keyof typeof en, string>

/** Spanish dictionary, checked against the English keys. */
export const es = {
  title: 'Código',
  editor: 'Código',
  loading: 'Representando el documento...',
  copy: 'Copiar',
  copied: 'Copiado',
  copyFailed: 'Error al copiar. Inténtelo de nuevo.',
  search: 'Buscar en el archivo',
  find: 'Buscar',
  next: 'Siguiente',
  previous: 'Anterior',
  matchCase: 'Coincidir mayúsculas y minúsculas',
  regexp: 'Expresión regular',
  wholeWord: 'Solo palabras completas',
  close: 'Cerrar búsqueda',
  currentMatch: 'Coincidencia actual',
  onLine: 'En la línea',
  matchCount: '{current} de {total}',
  noResults: 'Sin resultados',
  partial: 'La búsqueda solo incluye el contenido cargado',
  highlightFailed: 'No se pudo cargar el resaltado de sintaxis.',
} satisfies Record<keyof typeof en, string>

/** French dictionary, checked against the English keys. */
export const fr = {
  title: 'Coder',
  editor: 'Code',
  loading: 'Rendu du document...',
  copy: 'Copier',
  copied: 'Copié',
  copyFailed: 'Échec de la copie. Réessayez.',
  search: 'Rechercher dans le fichier',
  find: 'Rechercher',
  next: 'Suivant',
  previous: 'Précédent',
  matchCase: 'Respecter la casse',
  regexp: 'Expression régulière',
  wholeWord: 'Mot entier',
  close: 'Fermer la recherche',
  currentMatch: 'Correspondance actuelle',
  onLine: 'À la ligne',
  matchCount: '{current} sur {total}',
  noResults: 'Aucun résultat',
  partial: 'La recherche porte uniquement sur le contenu chargé',
  highlightFailed: 'Impossible de charger la coloration syntaxique.',
} satisfies Record<keyof typeof en, string>

/** German dictionary, checked against the English keys. */
export const de = {
  title: 'Code',
  editor: 'Code',
  loading: 'Dokument wird gerendert...',
  copy: 'Kopieren',
  copied: 'Kopiert',
  copyFailed: 'Kopieren fehlgeschlagen. Versuchen Sie es erneut.',
  search: 'In Datei suchen',
  find: 'Suchen',
  next: 'Nächste',
  previous: 'Vorherige',
  matchCase: 'Groß- und Kleinschreibung beachten',
  regexp: 'Regulärer Ausdruck',
  wholeWord: 'Nur ganzes Wort suchen',
  close: 'Suche schließen',
  currentMatch: 'Aktuelle Übereinstimmung',
  onLine: 'In Zeile',
  matchCount: '{current} von {total}',
  noResults: 'Keine Ergebnisse',
  partial: 'Die Suche umfasst nur geladene Inhalte',
  highlightFailed: 'Syntaxhervorhebung konnte nicht geladen werden.',
} satisfies Record<keyof typeof en, string>

/** Russian dictionary, checked against the English keys. */
export const ru = {
  title: 'Код',
  editor: 'Код',
  loading: 'Отрисовка документа...',
  copy: 'Копировать',
  copied: 'Скопировано',
  copyFailed: 'Не удалось скопировать. Повторите попытку.',
  search: 'Найти в файле',
  find: 'Найти',
  next: 'Следующее',
  previous: 'Предыдущее',
  matchCase: 'С учетом регистра',
  regexp: 'Регулярное выражение',
  wholeWord: 'Слово целиком',
  close: 'Закрыть поиск',
  currentMatch: 'Текущее совпадение',
  onLine: 'В строке',
  matchCount: '{current} из {total}',
  noResults: 'Нет результатов',
  partial: 'Поиск выполняется только по загруженному содержимому',
  highlightFailed: 'Не удалось загрузить подсветку синтаксиса.',
} satisfies Record<keyof typeof en, string>

/** Portuguese dictionary, checked against the English keys. */
export const pt = {
  title: 'Código',
  editor: 'Código',
  loading: 'Renderizando documento...',
  copy: 'Copiar',
  copied: 'Copiado',
  copyFailed: 'Falha ao copiar. Tente novamente.',
  search: 'Localizar no arquivo',
  find: 'Localizar',
  next: 'Próximo',
  previous: 'Anterior',
  matchCase: 'Diferenciar maiúsculas de minúsculas',
  regexp: 'Expressão regular',
  wholeWord: 'Palavra inteira',
  close: 'Fechar pesquisa',
  currentMatch: 'Correspondência atual',
  onLine: 'Na linha',
  matchCount: '{current} de {total}',
  noResults: 'Sem resultados',
  partial: 'A pesquisa inclui apenas o conteúdo carregado',
  highlightFailed: 'Falha ao carregar o realce de sintaxe.',
} satisfies Record<keyof typeof en, string>
