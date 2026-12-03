/** Locale-owned application casting controls. */
import type { AppCastFailureCode } from '../types.ts'

/** en preview controls. */
export const en = {
  title: 'Application cast',
  active: 'Operating',
  error: 'Preview unavailable',
  close: 'Close {name}',
  openPermissions: 'Open permissions',
  retry: 'Retry',
  failureScreenRecordingRequired: 'Allow Screen Recording for DSH Computer Use to preview windows',
  failureWindowClosed: 'The window closed',
  failureUnavailable: 'Live previews are unavailable in this Desktop',
  failureCapture: 'The preview could not start',
  failureDisplay: 'The preview picture could not be shown',
}
/** Registered preview strings. */
export type AppCastKey = keyof typeof en
/** zh preview controls. */
export const zh: Record<AppCastKey, string> = {
  title: '应用投屏',
  active: '操作中',
  error: '无法显示预览',
  close: '关闭 {name}',
  openPermissions: '打开权限设置',
  retry: '重试',
  failureScreenRecordingRequired: '需要允许「DSH Computer Use」录制屏幕才能显示预览',
  failureWindowClosed: '窗口已关闭',
  failureUnavailable: '当前 Desktop 不支持实时预览',
  failureCapture: '预览无法开始',
  failureDisplay: '无法显示预览画面',
}
/** de preview controls. */
export const de: Record<AppCastKey, string> = {
  title: 'Anwendungsansicht',
  active: 'In Bearbeitung',
  error: 'Vorschau nicht verfügbar',
  close: '{name} schließen',
  openPermissions: 'Berechtigungen öffnen',
  retry: 'Erneut versuchen',
  failureScreenRecordingRequired: 'Erlaube DSH Computer Use die Bildschirmaufzeichnung, um Fenster anzuzeigen',
  failureWindowClosed: 'Das Fenster wurde geschlossen',
  failureUnavailable: 'Live-Vorschauen sind in diesem Desktop nicht verfügbar',
  failureCapture: 'Die Vorschau konnte nicht starten',
  failureDisplay: 'Das Vorschaubild konnte nicht angezeigt werden',
}
/** es preview controls. */
export const es: Record<AppCastKey, string> = {
  title: 'Vista de aplicación',
  active: 'En uso',
  error: 'Vista previa no disponible',
  close: 'Cerrar {name}',
  openPermissions: 'Abrir permisos',
  retry: 'Reintentar',
  failureScreenRecordingRequired: 'Permite la grabación de pantalla de DSH Computer Use para ver ventanas',
  failureWindowClosed: 'La ventana se cerró',
  failureUnavailable: 'Las vistas previas en vivo no están disponibles en este Desktop',
  failureCapture: 'La vista previa no pudo iniciarse',
  failureDisplay: 'No se pudo mostrar la imagen de la vista previa',
}
/** fr preview controls. */
export const fr: Record<AppCastKey, string> = {
  title: 'Aperçu de l’application',
  active: 'En cours',
  error: 'Aperçu indisponible',
  close: 'Fermer {name}',
  openPermissions: 'Ouvrir les autorisations',
  retry: 'Réessayer',
  failureScreenRecordingRequired: 'Autorisez l’enregistrement d’écran de DSH Computer Use pour afficher des fenêtres',
  failureWindowClosed: 'La fenêtre est fermée',
  failureUnavailable: 'Les aperçus en direct ne sont pas disponibles dans ce Desktop',
  failureCapture: 'L’aperçu n’a pas pu démarrer',
  failureDisplay: 'L’image de l’aperçu n’a pas pu être affichée',
}
/** ja preview controls. */
export const ja: Record<AppCastKey, string> = {
  title: 'アプリの投影',
  active: '操作中',
  error: 'プレビューを表示できません',
  close: '{name} を閉じる',
  openPermissions: '権限を開く',
  retry: '再試行',
  failureScreenRecordingRequired: 'ウィンドウを表示するには DSH Computer Use の画面収録を許可してください',
  failureWindowClosed: 'ウィンドウは閉じられました',
  failureUnavailable: 'この Desktop ではライブプレビューを利用できません',
  failureCapture: 'プレビューを開始できませんでした',
  failureDisplay: 'プレビュー画像を表示できませんでした',
}
/** pt preview controls. */
export const pt: Record<AppCastKey, string> = {
  title: 'Vista da aplicação',
  active: 'Em utilização',
  error: 'Pré-visualização indisponível',
  close: 'Fechar {name}',
  openPermissions: 'Abrir permissões',
  retry: 'Tentar novamente',
  failureScreenRecordingRequired: 'Permita a gravação de tela do DSH Computer Use para mostrar janelas',
  failureWindowClosed: 'A janela foi fechada',
  failureUnavailable: 'As pré-visualizações ao vivo não estão disponíveis neste Desktop',
  failureCapture: 'Não foi possível iniciar a pré-visualização',
  failureDisplay: 'Não foi possível mostrar a imagem da pré-visualização',
}
/** ru preview controls. */
export const ru: Record<AppCastKey, string> = {
  title: 'Трансляция приложения',
  active: 'В работе',
  error: 'Просмотр недоступен',
  close: 'Закрыть {name}',
  openPermissions: 'Открыть разрешения',
  retry: 'Повторить',
  failureScreenRecordingRequired: 'Разрешите DSH Computer Use запись экрана, чтобы показывать окна',
  failureWindowClosed: 'Окно закрыто',
  failureUnavailable: 'Живой просмотр недоступен в этом Desktop',
  failureCapture: 'Не удалось запустить просмотр',
  failureDisplay: 'Не удалось показать изображение просмотра',
}

/**
 * Locale key naming what the person has to do about a failed capture.
 * @param code Classification of the failure.
 * @returns The key of the failure notice.
 */
export function failureKey(code: AppCastFailureCode): AppCastKey {
  switch (code) {
    case 'screen-recording-required': return 'failureScreenRecordingRequired'
    case 'window-not-found': return 'failureWindowClosed'
    case 'capture-unavailable': return 'failureUnavailable'
    default: return 'failureCapture'
  }
}
