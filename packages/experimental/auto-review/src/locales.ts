/** Locale-owned text of the prompt that asks the user when Auto authorization couldn't run; the cause stays verbatim. */

/** Text of one locale's failure prompt. */
type FailurePrompt = (count: number, cause: string) => string

/**
 * English prompt.
 * @param count - number of tool calls in the response.
 * @param cause - English cause, kept verbatim.
 * @returns the prompt text.
 */
export const en: FailurePrompt = (count, cause) =>
  `Auto authorization couldn't run for ${count === 1 ? 'this tool call' : `these ${count} tool calls`}: ${cause}. `
  + `Allow runs ${count === 1 ? 'it' : 'them'} without review. To fix this, choose another review model in Plugins → Auto permission mode, or switch to another permission mode.`

/**
 * Chinese prompt.
 * @param count - number of tool calls in the response.
 * @param cause - English cause, kept verbatim.
 * @returns the prompt text.
 */
export const zh: FailurePrompt = (count, cause) =>
  `自动授权无法检查${count === 1 ? '此工具调用' : `这 ${count} 个工具调用`}：${cause}。`
  + '允许后将不经审查直接运行。如需解决，请在“插件 → 自动权限模式”中更换审查模型，或切换到其他权限模式。'

/**
 * Japanese prompt.
 * @param count - number of tool calls in the response.
 * @param cause - English cause, kept verbatim.
 * @returns the prompt text.
 */
export const ja: FailurePrompt = (count, cause) =>
  `自動認可で${count === 1 ? 'このツール呼び出し' : ` ${count} 件のツール呼び出し`}を確認できませんでした: ${cause}。`
  + '許可するとレビューなしで実行されます。解決するには「プラグイン → 自動権限モード」で別のレビューモデルを選ぶか、別の権限モードに切り替えてください。'

/**
 * Spanish prompt.
 * @param count - number of tool calls in the response.
 * @param cause - English cause, kept verbatim.
 * @returns the prompt text.
 */
export const es: FailurePrompt = (count, cause) =>
  `La autorización automática no pudo comprobar ${count === 1 ? 'esta llamada a herramienta' : `estas ${count} llamadas a herramientas`}: ${cause}. `
  + `${count === 1 ? 'Si la permites, se ejecutará' : 'Si las permites, se ejecutarán'} sin revisión. `
  + 'Para solucionarlo, elige otro modelo de revisión en Complementos → Modo de permisos automático o cambia a otro modo de permisos.'

/**
 * French prompt.
 * @param count - number of tool calls in the response.
 * @param cause - English cause, kept verbatim.
 * @returns the prompt text.
 */
export const fr: FailurePrompt = (count, cause) =>
  `L’autorisation automatique n’a pas pu vérifier ${count === 1 ? 'cet appel d’outil' : `ces ${count} appels d’outils`} : ${cause}. `
  + `${count === 1 ? 'Si vous l’autorisez, il s’exécute' : 'Si vous les autorisez, ils s’exécutent'} sans examen. `
  + 'Pour corriger cela, choisissez un autre modèle d’examen dans Plugins → Mode d’autorisation automatique ou passez à un autre mode d’autorisation.'

/**
 * German prompt.
 * @param count - number of tool calls in the response.
 * @param cause - English cause, kept verbatim.
 * @returns the prompt text.
 */
export const de: FailurePrompt = (count, cause) =>
  `Die automatische Autorisierung konnte ${count === 1 ? 'diesen Tool-Aufruf' : `diese ${count} Tool-Aufrufe`} nicht prüfen: ${cause}. `
  + `Wenn Sie ${count === 1 ? 'ihn zulassen, wird er' : 'sie zulassen, werden sie'} ohne Prüfung ausgeführt. `
  + 'Wählen Sie zur Behebung unter Plugins → Automatischer Berechtigungsmodus ein anderes Prüfmodell oder wechseln Sie in einen anderen Berechtigungsmodus.'

/**
 * Russian prompt.
 * @param count - number of tool calls in the response.
 * @param cause - English cause, kept verbatim.
 * @returns the prompt text.
 */
export const ru: FailurePrompt = (count, cause) =>
  `Автоматической авторизации не удалось проверить ${count === 1 ? 'этот вызов инструмента' : `эти вызовы инструментов (${count})`}: ${cause}. `
  + `Если разрешить, ${count === 1 ? 'он выполнится' : 'они выполнятся'} без проверки. `
  + 'Чтобы исправить это, выберите другую модель проверки в разделе «Плагины → Автоматический режим разрешений» или переключитесь на другой режим разрешений.'

/**
 * Portuguese prompt.
 * @param count - number of tool calls in the response.
 * @param cause - English cause, kept verbatim.
 * @returns the prompt text.
 */
export const pt: FailurePrompt = (count, cause) =>
  `A autorização automática não conseguiu verificar ${count === 1 ? 'esta chamada de ferramenta' : `estas ${count} chamadas de ferramentas`}: ${cause}. `
  + `Se você permitir, ${count === 1 ? 'ela será executada' : 'elas serão executadas'} sem revisão. `
  + 'Para corrigir, escolha outro modelo de revisão em Plug-ins → Modo de permissão automático ou mude para outro modo de permissão.'

/**
 * Build every translation of the failure prompt.
 * @param count - number of tool calls in the response.
 * @param cause - English cause, kept verbatim.
 * @returns text for the Client's localized-text resolver.
 */
export function failurePrompt(count: number, cause: string): Record<'en' | 'zh' | 'ja' | 'es' | 'fr' | 'de' | 'ru' | 'pt', string> {
  return {
    en: en(count, cause),
    zh: zh(count, cause),
    ja: ja(count, cause),
    es: es(count, cause),
    fr: fr(count, cause),
    de: de(count, cause),
    ru: ru(count, cause),
    pt: pt(count, cause),
  }
}
