/** Localized copy for the floating Host CPU capture launcher. */
export const zh = {
  launcher: 'NodeJS 诊断与 Host CPU 采样',
  launcherUnread: 'NodeJS 诊断与 Host CPU 采样，{count} 条未查看',
  heading: '卡顿采样',
  empty: '暂无卡顿采样',
  loading: '正在读取采样',
  failed: '无法读取采样',
  refresh: '刷新',
  openPanel: '打开 NodeJS 诊断',
  capturedAt: '{date} {time}',
  date: '{year}年{month}月{day}日',
  time: '{hour}:{minute}:{second}',
  milliseconds: '毫秒',
}

/** English labels checked against the launcher dictionary. */
export const en: Record<keyof typeof zh, string> = {
  launcher: 'NodeJS inspector and Host CPU captures',
  launcherUnread: 'NodeJS inspector and Host CPU captures, {count} not viewed',
  heading: 'Captured stalls',
  empty: 'No captured stalls',
  loading: 'Loading captures',
  failed: 'Could not load captures',
  refresh: 'Refresh',
  openPanel: 'Open NodeJS inspector',
  capturedAt: '{date} {time}',
  date: '{year}-{month}-{day}',
  time: '{hour}:{minute}:{second}',
  milliseconds: 'ms',
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Host CPU capture launcher copy. */
    inspectorLauncher: keyof typeof zh
  }
}

/** Japanese copy, checked against the English keys. */
export const ja = {
  launcher: 'NodeJS インスペクターと Host CPU キャプチャ',
  launcherUnread: 'NodeJS インスペクターと Host CPU キャプチャ、未確認 {count} 件',
  heading: 'キャプチャ済みのストール',
  empty: 'キャプチャ済みのストールはありません',
  loading: 'キャプチャを読み込み中',
  failed: 'キャプチャを読み込めませんでした',
  refresh: '更新',
  openPanel: 'NodeJS インスペクターを開く',
  capturedAt: '{date} {time}',
  date: '{year}年{month}月{day}日',
  time: '{hour}:{minute}:{second}',
  milliseconds: 'ms',
} satisfies Record<keyof typeof en, string>

/** Spanish dictionary, checked against the English keys. */
export const es = {
  launcher: 'Inspector NodeJS y capturas de CPU del Host',
  launcherUnread: 'Inspector NodeJS y capturas de CPU del Host, {count} sin ver',
  heading: 'Bloqueos capturados',
  empty: 'No hay bloqueos capturados',
  loading: 'Cargando capturas',
  failed: 'No se pudieron cargar las capturas',
  refresh: 'Actualizar',
  openPanel: 'Abrir inspector NodeJS',
  capturedAt: '{date} {time}',
  date: '{day}/{month}/{year}',
  time: '{hour}:{minute}:{second}',
  milliseconds: 'ms',
} satisfies Record<keyof typeof en, string>

/** French dictionary, checked against the English keys. */
export const fr = {
  launcher: 'Inspecteur NodeJS et captures CPU du Host',
  launcherUnread: 'Inspecteur NodeJS et captures CPU du Host, non consultées : {count}',
  heading: 'Blocages capturés',
  empty: 'Aucun blocage capturé',
  loading: 'Chargement des captures',
  failed: 'Impossible de charger les captures',
  refresh: 'Actualiser',
  openPanel: "Ouvrir l'inspecteur NodeJS",
  capturedAt: '{date} {time}',
  date: '{day}/{month}/{year}',
  time: '{hour}:{minute}:{second}',
  milliseconds: 'ms',
} satisfies Record<keyof typeof en, string>

/** German dictionary, checked against the English keys. */
export const de = {
  launcher: 'NodeJS-Inspektor und Host-CPU-Aufzeichnungen',
  launcherUnread: 'NodeJS-Inspektor und Host-CPU-Aufzeichnungen, {count} nicht angesehen',
  heading: 'Aufgezeichnete Blockierungen',
  empty: 'Keine aufgezeichneten Blockierungen',
  loading: 'Aufzeichnungen werden geladen',
  failed: 'Aufzeichnungen konnten nicht geladen werden',
  refresh: 'Aktualisieren',
  openPanel: 'NodeJS-Inspektor öffnen',
  capturedAt: '{date} {time}',
  date: '{day}.{month}.{year}',
  time: '{hour}:{minute}:{second}',
  milliseconds: 'ms',
} satisfies Record<keyof typeof en, string>

/** Russian dictionary, checked against the English keys. */
export const ru = {
  launcher: 'Инспектор NodeJS и записи CPU хоста',
  launcherUnread: 'Инспектор NodeJS и записи CPU хоста, не просмотрено: {count}',
  heading: 'Записанные зависания',
  empty: 'Нет записанных зависаний',
  loading: 'Загрузка записей',
  failed: 'Не удалось загрузить записи',
  refresh: 'Обновить',
  openPanel: 'Открыть инспектор NodeJS',
  capturedAt: '{date} {time}',
  date: '{day}.{month}.{year}',
  time: '{hour}:{minute}:{second}',
  milliseconds: 'мс',
} satisfies Record<keyof typeof en, string>

/** Portuguese dictionary, checked against the English keys. */
export const pt = {
  launcher: 'Inspetor NodeJS e capturas de CPU do Host',
  launcherUnread: 'Inspetor NodeJS e capturas de CPU do Host, não visualizadas: {count}',
  heading: 'Travamentos capturados',
  empty: 'Nenhum travamento capturado',
  loading: 'Carregando capturas',
  failed: 'Não foi possível carregar as capturas',
  refresh: 'Atualizar',
  openPanel: 'Abrir inspetor NodeJS',
  capturedAt: '{date} {time}',
  date: '{day}/{month}/{year}',
  time: '{hour}:{minute}:{second}',
  milliseconds: 'ms',
} satisfies Record<keyof typeof en, string>
