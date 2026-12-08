/** Localized labels for the NodeJS inspector bottom panel and command. */
export const zh = {
  title: 'NodeJS 诊断',
  toggle: '展开或收起 NodeJS 诊断',
  close: '收起',
  resize: '调整 NodeJS 诊断面板高度',
  frameTitle: 'NodeJS 诊断',
  tabsLabel: '开发者工具视图',
  tabError: '此标签页渲染失败',
  panelError: '此面板渲染失败',
  retry: '重试',
}

/** English labels checked against the bottom-panel dictionary. */
export const en: Record<keyof typeof zh, string> = {
  title: 'NodeJS inspector',
  toggle: 'Toggle NodeJS inspector',
  close: 'Collapse',
  resize: 'Resize NodeJS inspector panel',
  frameTitle: 'NodeJS inspector',
  tabsLabel: 'Developer tools views',
  tabError: 'This tab failed to render.',
  panelError: 'This panel failed to render.',
  retry: 'Retry',
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Shared Inspector frontend copy. */
    inspectorPanel: keyof typeof zh
  }
}

/** Japanese copy, checked against the English keys. */
export const ja = {
  'title': 'NodeJS インスペクター',
  'toggle': 'NodeJS インスペクターの表示切り替え',
  'close': '折りたたむ',
  'resize': 'NodeJS インスペクターパネルのサイズ変更',
  'frameTitle': 'NodeJS インスペクター',
  'tabsLabel': '開発者ツールのビュー',
  'tabError': 'このタブを表示できませんでした',
  'panelError': 'このパネルを表示できませんでした',
  'retry': '再試行',
} satisfies Record<keyof typeof en, string>

/** Spanish dictionary, checked against the English keys. */
export const es = {
  title: 'Inspector NodeJS',
  toggle: 'Alternar inspector NodeJS',
  close: 'Contraer',
  resize: 'Cambiar el tamaño del panel inspector NodeJS',
  frameTitle: 'Inspector NodeJS',
  tabsLabel: 'Vistas de herramientas de desarrollo',
  tabError: 'No se pudo representar esta pestaña.',
  panelError: 'No se pudo representar este panel.',
  retry: 'Reintentar',
} satisfies Record<keyof typeof en, string>

/** French dictionary, checked against the English keys. */
export const fr = {
  title: 'Inspecteur NodeJS',
  toggle: "Basculer l'inspecteur NodeJS",
  close: 'Réduire',
  resize: "Redimensionner le panneau d'inspection NodeJS",
  frameTitle: 'Inspecteur NodeJS',
  tabsLabel: 'Vues des outils de développement',
  tabError: "Impossible d'afficher cet onglet.",
  panelError: "Impossible d'afficher ce panneau.",
  retry: 'Réessayer',
} satisfies Record<keyof typeof en, string>

/** German dictionary, checked against the English keys. */
export const de = {
  title: 'NodeJS-Inspektor',
  toggle: 'Schalten Sie den NodeJS-Inspektor um',
  close: 'Einklappen',
  resize: 'Größe des NodeJS-Inspektorfelds ändern',
  frameTitle: 'NodeJS-Inspektor',
  tabsLabel: 'Ansichten der Entwicklerwerkzeuge',
  tabError: 'Dieser Tab konnte nicht angezeigt werden.',
  panelError: 'Dieses Panel konnte nicht angezeigt werden.',
  retry: 'Erneut versuchen',
} satisfies Record<keyof typeof en, string>

/** Russian dictionary, checked against the English keys. */
export const ru = {
  title: 'NodeJS инспектор',
  toggle: 'Переключить инспектор NodeJS',
  close: 'Свернуть',
  resize: 'Изменение размера панели инспектора NodeJS',
  frameTitle: 'NodeJS инспектор',
  tabsLabel: 'Представления инструментов разработчика',
  tabError: 'Не удалось отобразить эту вкладку.',
  panelError: 'Не удалось отобразить эту панель.',
  retry: 'Повторить',
} satisfies Record<keyof typeof en, string>

/** Portuguese dictionary, checked against the English keys. */
export const pt = {
  title: 'NodeJS inspetor',
  toggle: 'Alternar inspetor NodeJS',
  close: 'Recolher',
  resize: 'Redimensionar painel do inspetor NodeJS',
  frameTitle: 'NodeJS inspetor',
  tabsLabel: 'Visualizações das ferramentas de desenvolvimento',
  tabError: 'Não foi possível renderizar esta aba.',
  panelError: 'Não foi possível renderizar este painel.',
  retry: 'Tentar novamente',
} satisfies Record<keyof typeof en, string>
