/** Locale-owned application casting controls. */
/** en preview controls. */
export const en = {
  title: 'Application cast',
  enabled: 'Automatically show CUA windows',
  active: 'Operating',
  error: 'Preview unavailable',
  close: 'Close {name}',
}
/** Registered preview strings. */
export type AppCastKey = keyof typeof en
/** zh preview controls. */
export const zh: Record<AppCastKey, string> = {
  title: '应用投屏',
  enabled: '自动显示 CUA 投屏',
  active: '操作中',
  error: '无法显示预览',
  close: '关闭 {name}',
}
/** de preview controls. */
export const de: Record<AppCastKey, string> = {
  title: 'Anwendungsansicht',
  enabled: 'CUA-Fenster automatisch anzeigen',
  active: 'In Bearbeitung',
  error: 'Vorschau nicht verfügbar',
  close: '{name} schließen',
}
/** es preview controls. */
export const es: Record<AppCastKey, string> = {
  title: 'Vista de aplicación',
  enabled: 'Mostrar ventanas de CUA automáticamente',
  active: 'En uso',
  error: 'Vista previa no disponible',
  close: 'Cerrar {name}',
}
/** fr preview controls. */
export const fr: Record<AppCastKey, string> = {
  title: 'Aperçu de l’application',
  enabled: 'Afficher automatiquement les fenêtres CUA',
  active: 'En cours',
  error: 'Aperçu indisponible',
  close: 'Fermer {name}',
}
/** ja preview controls. */
export const ja: Record<AppCastKey, string> = {
  title: 'アプリの投影',
  enabled: 'CUA のウィンドウを自動表示',
  active: '操作中',
  error: 'プレビューを表示できません',
  close: '{name} を閉じる',
}
/** pt preview controls. */
export const pt: Record<AppCastKey, string> = {
  title: 'Vista da aplicação',
  enabled: 'Mostrar janelas CUA automaticamente',
  active: 'Em utilização',
  error: 'Pré-visualização indisponível',
  close: 'Fechar {name}',
}
/** ru preview controls. */
export const ru: Record<AppCastKey, string> = {
  title: 'Трансляция приложения',
  enabled: 'Автоматически показывать окна CUA',
  active: 'В работе',
  error: 'Просмотр недоступен',
  close: 'Закрыть {name}',
}
