import { zoomEn, zoomJa, zoomEs, zoomFr, zoomDe, zoomRu, zoomPt, zoomZh } from '../zoom/locales.ts'

/** Copy owned by the PDF renderer. */
export const zh = {
  ...zoomZh,
  title: 'PDF',
  pageImage: 'PDF 第 {page} 页',
  pageFailed: 'PDF 第 {page} 页无法显示',
  viewFailedPages: '{count} 页无法显示，点击查看',
  failedPagesTitle: '无法显示的页面',
  failedPagesDescription: '以下页面无法渲染，其余页面仍可正常预览',
  failedPagesCount: '{count} 页',
  closeDetails: '关闭页面详情',
  loading: '文档渲染中...',
  failed: '无法显示 PDF：{message}',
  password: '此 PDF 需要密码，暂不支持预览',
  workerFailed: 'PDF 渲染进程无法继续，请重试',
  unsupported: 'PDF 预览需要完整文件内容',
  retry: '重试',
} satisfies Record<string, string>

/** PDF translation keys shared by both dictionaries. */
export type PdfLocaleKey = keyof typeof zh

/** English PDF-renderer dictionary. */
export const en = {
  ...zoomEn,
  title: 'PDF',
  pageImage: 'PDF page {page}',
  pageFailed: 'PDF page {page} could not be displayed',
  viewFailedPages: 'Pages that could not be displayed: {count}. Click to view.',
  failedPagesTitle: 'Pages that could not be displayed',
  failedPagesDescription: 'These pages could not be rendered. Other pages remain available.',
  failedPagesCount: 'Pages: {count}',
  closeDetails: 'Close page details',
  loading: 'Rendering document...',
  failed: 'Cannot display PDF: {message}',
  password: 'This PDF requires a password; password-protected previews are not supported.',
  workerFailed: 'The PDF rendering process could not continue. Please retry.',
  unsupported: 'PDF preview requires the complete file contents.',
  retry: 'Retry',
} satisfies Record<PdfLocaleKey, string>

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** PDF page, loading, and failure messages. */
    sidebarPdf: PdfLocaleKey
  }
}

/** Japanese copy, checked against the English keys. */
export const ja = {
  ...zoomJa,
  'title': 'PDF',
  'pageImage': 'PDFページ {page}',
  'pageFailed': 'PDFページ {page} を表示できませんでした',
  'viewFailedPages': '表示できないページ: {count}。クリックして表示。',
  'failedPagesTitle': '表示できないページ',
  'failedPagesDescription': 'これらのページはレンダリングできませんでした。他のページは引き続き表示できます。',
  'failedPagesCount': 'ページ: {count}',
  'closeDetails': 'ページの詳細を閉じる',
  'loading': 'ドキュメントをレンダリング中...',
  'failed': 'PDFを表示できません: {message}',
  'password': 'このPDFにはパスワードが必要です。パスワード保護されたプレビューはサポートされていません。',
  'workerFailed': 'PDFのレンダリング処理を続行できませんでした。再試行してください。',
  'unsupported': 'PDFのプレビューには完全なファイル内容が必要です。',
  'retry': '再試行',
} satisfies Record<keyof typeof en, string>

/** Spanish dictionary, checked against the English keys. */
export const es = {
  ...zoomEs,
  title: 'PDF',
  pageImage: 'Página PDF {page}',
  pageFailed: 'No se pudo mostrar la página PDF {page}',
  viewFailedPages: 'Páginas que no se pudieron mostrar: {count}. Haga clic para ver.',
  failedPagesTitle: 'Páginas que no se pudieron mostrar',
  failedPagesDescription: 'No se pudieron renderizar estas páginas. Las demás páginas siguen disponibles.',
  failedPagesCount: 'Páginas: {count}',
  closeDetails: 'Cerrar detalles de páginas',
  loading: 'Representando documento...',
  failed: 'No se puede mostrar PDF: {message}',
  password: 'Este PDF requiere una contraseña; No se admiten vistas previas protegidas con contraseña.',
  workerFailed: 'El proceso de renderizado de PDF no pudo continuar. Vuelva a intentarlo.',
  unsupported: 'La vista previa de PDF requiere el contenido completo del archivo.',
  retry: 'Reintentar',
} satisfies Record<keyof typeof en, string>

/** French dictionary, checked against the English keys. */
export const fr = {
  ...zoomFr,
  title: 'PDF',
  pageImage: 'Page PDF {page}',
  pageFailed: "Impossible d'afficher la page PDF {page}",
  viewFailedPages: 'Pages impossibles à afficher : {count}. Cliquez pour voir.',
  failedPagesTitle: 'Pages impossibles à afficher',
  failedPagesDescription: "Ces pages n'ont pas pu être rendues. Les autres pages restent disponibles.",
  failedPagesCount: 'Pages : {count}',
  closeDetails: 'Fermer les détails des pages',
  loading: 'Rendu du document...',
  failed: "Impossible d'afficher le PDF : {message}",
  password: 'Ce PDF nécessite un mot de passe ; les aperçus protégés par mot de passe ne sont pas pris en charge.',
  workerFailed: "Le processus de rendu PDF n'a pas pu continuer. Veuillez réessayer.",
  unsupported: "L'aperçu PDF nécessite le contenu complet du fichier.",
  retry: 'Réessayer',
} satisfies Record<keyof typeof en, string>

/** German dictionary, checked against the English keys. */
export const de = {
  ...zoomDe,
  title: 'PDF',
  pageImage: 'PDF-Seite {page}',
  pageFailed: 'PDF-Seite {page} konnte nicht angezeigt werden',
  viewFailedPages: 'Seiten, die nicht angezeigt werden konnten: {count}. Klicken Sie zum Anzeigen.',
  failedPagesTitle: 'Seiten, die nicht angezeigt werden konnten',
  failedPagesDescription: 'Diese Seiten konnten nicht gerendert werden. Andere Seiten bleiben verfügbar.',
  failedPagesCount: 'Seiten: {count}',
  closeDetails: 'Seitendetails schließen',
  loading: 'Dokument wird gerendert...',
  failed: 'PDF kann nicht angezeigt werden: {message}',
  password: 'Für dieses PDF ist ein Passwort erforderlich. Passwortgeschützte Vorschauen werden nicht unterstützt.',
  workerFailed: 'Der PDF-Rendering-Prozess konnte nicht fortgesetzt werden. Bitte versuchen Sie es erneut.',
  unsupported: 'Für die PDF-Vorschau ist der vollständige Dateiinhalt erforderlich.',
  retry: 'Erneut versuchen',
} satisfies Record<keyof typeof en, string>

/** Russian dictionary, checked against the English keys. */
export const ru = {
  ...zoomRu,
  title: 'PDF',
  pageImage: 'PDF-страница {page}',
  pageFailed: 'Не удалось отобразить PDF-страницу {page}',
  viewFailedPages: 'Не удалось отобразить страницы: {count}. Нажмите, чтобы просмотреть.',
  failedPagesTitle: 'Не удалось отобразить страницы',
  failedPagesDescription: 'Эти страницы не удалось отобразить. Остальные страницы остаются доступными.',
  failedPagesCount: 'Страницы: {count}',
  closeDetails: 'Закрыть сведения о страницах',
  loading: 'Оформление документа...',
  failed: 'Невозможно отобразить PDF: {message}',
  password: 'Для этого PDF-файла требуется пароль; предварительный просмотр, защищенный паролем, не поддерживается.',
  workerFailed: 'Процесс рендеринга PDF не может быть продолжен. Пожалуйста, повторите попытку.',
  unsupported: 'Для предварительного просмотра PDF требуется полное содержимое файла.',
  retry: 'Повторить',
} satisfies Record<keyof typeof en, string>

/** Portuguese dictionary, checked against the English keys. */
export const pt = {
  ...zoomPt,
  title: 'PDF',
  pageImage: 'Página PDF {page}',
  pageFailed: 'Não foi possível exibir a página PDF {page}',
  viewFailedPages: 'Páginas que não puderam ser exibidas: {count}. Clique para visualizar.',
  failedPagesTitle: 'Páginas que não puderam ser exibidas',
  failedPagesDescription: 'Não foi possível renderizar estas páginas. As outras páginas continuam disponíveis.',
  failedPagesCount: 'Páginas: {count}',
  closeDetails: 'Fechar detalhes das páginas',
  loading: 'Renderizando documento...',
  failed: 'Não é possível exibir PDF: {message}',
  password: 'Este PDF requer uma senha; visualizações protegidas por senha não são suportadas.',
  workerFailed: 'O processo de renderização do PDF não pôde continuar. Por favor, tente novamente.',
  unsupported: 'A visualização do PDF requer o conteúdo completo do arquivo.',
  retry: 'Tentar novamente',
} satisfies Record<keyof typeof en, string>
