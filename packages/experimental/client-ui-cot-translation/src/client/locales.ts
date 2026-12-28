/** Locale-owned copy for reasoning translation and its preferences. */
import type { SettingsFormLabels } from '@deepseek-ai/dsh-client-ui-primitives/client'

/** Dictionary namespace for this plugin. */
export const NS = 'cotTranslation'

/** English copy and key source. */
export const en = {
  provider: 'Translation service', google: 'Google', bing: 'Bing',
  selectedModel: 'Selected model',
  providerUnavailableOption: '{provider} — unavailable',
  providerUnavailable: 'The model service is disabled. Choose Bing or Google, or enable the model service.',
  modelFailed: 'Model translation failed. Showing the original. Check your credentials and the translation model in cordis.patch.yml.',
  modelNotice: 'Each uncached fragment is sent in a separate request to the translation model you choose on this page. The model provider may charge for these requests. Reopening reasoning reuses saved results when the text, languages, model and request settings match.',
  modelHint: 'Translation model settings apply only after you choose “{selectedModel}” as the translation service and save.',
  anonymousNotice: 'Bing and Google need no translation login or API key. Their anonymous endpoints may reject or limit requests.', targetLanguage: 'Target language',
  targetLanguageHint: 'auto follows the UI language; language codes such as zh, en, and ja also work.',
  privacy: 'Expanded reasoning is sent to the selected service. It may contain private code or conversation details.',
  translation: 'View translation', original: 'View original', retry: 'Retry', failed: 'Translation failed. Showing the original.',
  translating: 'Translating reasoning', invalidProvider: 'Choose a translation service.', invalidLanguage: 'Enter auto or a language code, such as zh, en, or ja.',
  overridden: 'Overridden', reset: 'Reset to default',
  unavailable: 'Translation preferences are unavailable.', readOnly: 'This deployment stores settings read-only.',
  saveFailed: 'The deployment did not accept these values; they were left for you to correct.', save: 'Save', saving: 'Saving…',
  copy: 'Copy', copied: 'Copied', codeTitle: 'Code block', wrap: 'Wrap lines', unwrap: 'Unwrap lines', footnotes: 'Footnotes',
}

/** Locale dictionary key union. */
export type CotTranslationKey = keyof typeof en

/** Chinese copy. */
export const zh: Record<CotTranslationKey, string> = {
  provider: '翻译服务', google: 'Google', bing: 'Bing',
  selectedModel: '所选模型',
  providerUnavailableOption: '{provider} — 不可用',
  providerUnavailable: '模型服务未启用。请改选 Bing 或 Google，或启用模型服务',
  modelFailed: '模型翻译失败，已显示原文。请检查凭据和 cordis.patch.yml 中的翻译模型配置',
  modelNotice: '每个未缓存片段都会单独发送给本页选定的翻译模型，模型提供商可能会收费。原文、语言、模型和请求设置相同时，重新展开会复用已保存的译文',
  modelHint: '将翻译服务设为“{selectedModel}”并保存后，翻译模型设置才会生效',
  anonymousNotice: 'Bing 和 Google 翻译无需额外登录或 API key，但匿名接口可能拒绝或限制请求', targetLanguage: '目标语言',
  targetLanguageHint: 'auto 使用界面语言；也可填写语言代码，例如 zh、en、ja',
  privacy: '展开的思考内容会发送给所选翻译服务，可能包含私有代码或对话细节。',
  translation: '查看译文', original: '查看原文', retry: '重试', failed: '翻译暂不可用，已显示原文',
  translating: '正在翻译思考内容', invalidProvider: '请选择翻译服务', invalidLanguage: '请填写 auto 或语言代码，例如 zh、en、ja',
  overridden: '已覆盖', reset: '恢复默认',
  unavailable: '翻译设置暂不可用', readOnly: '本部署的设置为只读',
  saveFailed: '本部署没有接受这些值，已保留供你修改', save: '保存', saving: '保存中…',
  copy: '复制', copied: '已复制', codeTitle: '代码块', wrap: '自动换行', unwrap: '不换行', footnotes: '脚注',
}

/**
 * Read shared form chrome from the plugin dictionary.
 * @param t - current locale reader.
 * @returns localized form labels.
 */
export function formLabels(t: (key: CotTranslationKey) => string): SettingsFormLabels {
  return { unavailable: t('unavailable'), readOnly: t('readOnly'), saveFailed: t('saveFailed'), save: t('save'), saving: t('saving') }
}

/** Japanese copy, checked against the English keys. */
export const ja = {
  'provider': '翻訳サービス',
  'google': 'Google',
  'bing': 'Bing',
  selectedModel: '選択したモデル',
  'providerUnavailableOption': '{provider} — 利用不可',
  providerUnavailable: 'モデルサービスが無効です。Bing か Google を選ぶか、モデルサービスを有効にしてください。',
  modelFailed: 'モデルによる翻訳に失敗したため、原文を表示しています。認証情報と cordis.patch.yml の翻訳モデル設定を確認してください。',
  modelNotice: 'キャッシュにない各断片は、このページで選択した翻訳モデルに個別に送信されます。モデルの提供元から料金を請求される場合があります。原文、言語、モデル、リクエスト設定が同じ場合は保存済みの翻訳を再利用します。',
  modelHint: '翻訳サービスを「{selectedModel}」に変更して保存すると、翻訳モデルの設定が適用されます。',
  'anonymousNotice': 'Bing と Google は翻訳のログインや API キーが不要です。これらの匿名エンドポイントはリクエストを拒否したり制限したりする場合があります。',
  'targetLanguage': '翻訳先の言語',
  'targetLanguageHint': 'auto は UI の言語に従います。zh、en、ja などの言語コードも使用できます。',
  'privacy': '展開された推論は選択したサービスに送信されます。非公開のコードや会話の詳細が含まれている可能性があります。',
  'translation': '翻訳を表示',
  'original': '原文を表示',
  'retry': '再試行',
  'failed': '翻訳に失敗しました。原文を表示しています。',
  'translating': '推論を翻訳中',
  'invalidProvider': '翻訳サービスを選択してください。',
  'invalidLanguage': 'auto または zh、en、ja などの言語コードを入力してください。',
  'overridden': '上書き済み',
  'reset': 'デフォルトに戻す',
  'unavailable': '翻訳設定を利用できません。',
  'readOnly': 'このデプロイでは設定は読み取り専用で保存されます。',
  'saveFailed': 'このデプロイでは値が受け入れられませんでした。修正のために値はそのまま残されています。',
  'save': '保存',
  'saving': '保存中…',
  'copy': 'コピー',
  'copied': 'コピーしました',
  'codeTitle': 'コードブロック',
  'wrap': '折り返し',
  'unwrap': '折り返しを解除',
  'footnotes': '脚注',
} satisfies Record<keyof typeof en, string>

/** Spanish dictionary, checked against the English keys. */
export const es = {
  provider: 'Servicio de traducción', google: 'Google', bing: 'Bing',
  selectedModel: 'Modelo seleccionado',
  providerUnavailableOption: '{provider} — no disponible',
  providerUnavailable: 'El servicio de modelos está desactivado. Elige Bing o Google, o activa el servicio de modelos.',
  modelFailed: 'Falló la traducción con el modelo. Se muestra el original. Revisa tus credenciales y el modelo de traducción en cordis.patch.yml.',
  modelNotice: 'Cada fragmento sin traducción en caché se envía por separado al modelo de traducción que elijas en esta página. El proveedor del modelo puede cobrar por estas solicitudes. Las traducciones guardadas se reutilizan si coinciden el texto, los idiomas, el modelo y los ajustes de la solicitud.',
  modelHint: 'Los ajustes del modelo de traducción solo se aplican después de elegir «{selectedModel}» como servicio de traducción y guardar los cambios.',
  anonymousNotice: 'Bing y Google no necesitan inicio de sesión de traducción ni clave API. Sus puntos finales anónimos pueden rechazar o limitar solicitudes.', targetLanguage: 'Idioma de destino',
  targetLanguageHint: 'auto sigue el idioma de la interfaz de usuario; Los códigos de idioma como zh, en y ja también funcionan.',
  privacy: 'Se envía el razonamiento ampliado al servicio seleccionado. Puede contener código privado o detalles de la conversación.',
  translation: 'Ver traducción', original: 'Ver original', retry: 'Reintentar', failed: 'La traducción falló. Mostrando el original.',
  translating: 'Traducir razonamiento', invalidProvider: 'Elija un servicio de traducción.', invalidLanguage: 'Ingrese auto o un código de idioma, como zh, en o ja.',
  overridden: 'Anulado', reset: 'Restablecer los valores predeterminados',
  unavailable: 'Las preferencias de traducción no están disponibles.', readOnly: 'Esta implementación almacena configuraciones de solo lectura.',
  saveFailed: 'El despliegue no aceptó estos valores; quedaron para que usted los corrigiera.', save: 'Guardar', saving: 'Guardando…',
  copy: 'Copiar', copied: 'Copiado', codeTitle: 'Bloque de código', wrap: 'Ajustar líneas', unwrap: 'Desenvolver líneas', footnotes: 'Notas a pie de página',
} satisfies Record<keyof typeof en, string>

/** French dictionary, checked against the English keys. */
export const fr = {
  provider: 'Service de traduction', google: 'Google', bing: 'Bing',
  selectedModel: 'Modèle sélectionné',
  providerUnavailableOption: '{provider} — indisponible',
  providerUnavailable: 'Le service de modèles est désactivé. Choisissez Bing ou Google, ou activez le service de modèles.',
  modelFailed: 'La traduction par le modèle a échoué. Le texte original s’affiche. Vérifiez vos identifiants et le modèle de traduction dans cordis.patch.yml.',
  modelNotice: 'Chaque fragment sans traduction en cache est envoyé séparément au modèle de traduction choisi sur cette page. Le fournisseur du modèle peut facturer ces requêtes. Les traductions enregistrées sont réutilisées si le texte, les langues, le modèle et les paramètres de requête sont identiques.',
  modelHint: 'Les paramètres du modèle de traduction ne s’appliquent qu’après avoir choisi « {selectedModel} » comme service de traduction et enregistré ce choix.',
  anonymousNotice: "Bing et Google n'ont pas besoin de connexion de traduction ni de clé API. Leurs points de terminaison anonymes peuvent rejeter ou limiter les demandes.", targetLanguage: 'Langue cible',
  targetLanguageHint: "auto suit la langue de l'interface utilisateur ; les codes de langue tels que zh, en et ja fonctionnent également.",
  privacy: 'Le raisonnement étendu est envoyé au service sélectionné. Il peut contenir du code privé ou des détails de conversation.',
  translation: 'Voir la traduction', original: "Voir l'original", retry: 'Réessayer', failed: "La traduction a échoué. Montrant l'original.",
  translating: 'Traduire le raisonnement', invalidProvider: 'Choisissez un service de traduction.', invalidLanguage: 'Saisissez auto ou un code de langue, tel que zh, en ou ja.',
  overridden: 'Remplacé', reset: 'Réinitialiser aux valeurs par défaut',
  unavailable: 'Les préférences de traduction ne sont pas disponibles.', readOnly: 'Ce déploiement stocke les paramètres en lecture seule.',
  saveFailed: "Le déploiement n'a pas accepté ces valeurs ; ils vous ont été laissés à corriger.", save: 'Enregistrer', saving: 'Sauvegarde…',
  copy: 'Copier', copied: 'Copié', codeTitle: 'Bloc de code', wrap: 'Activer le retour à la ligne', unwrap: 'Dérouler les lignes', footnotes: 'Notes de bas de page',
} satisfies Record<keyof typeof en, string>

/** German dictionary, checked against the English keys. */
export const de = {
  provider: 'Übersetzungsdienst', google: 'Google', bing: 'Bing',
  selectedModel: 'Ausgewähltes Modell',
  providerUnavailableOption: '{provider} – nicht verfügbar',
  providerUnavailable: 'Der Modelldienst ist deaktiviert. Wählen Sie Bing oder Google oder aktivieren Sie den Modelldienst.',
  modelFailed: 'Die Übersetzung mit dem Modell ist fehlgeschlagen. Der Originaltext wird angezeigt. Prüfen Sie Ihre Zugangsdaten und das Übersetzungsmodell in cordis.patch.yml.',
  modelNotice: 'Jeder Abschnitt ohne zwischengespeicherte Übersetzung wird einzeln an das auf dieser Seite ausgewählte Übersetzungsmodell gesendet. Der Modellanbieter kann diese Anfragen in Rechnung stellen. Bei gleichem Text, gleichen Sprachen, gleichem Modell und gleichen Anfrageeinstellungen wird die gespeicherte Übersetzung verwendet.',
  modelHint: 'Die Einstellungen für das Übersetzungsmodell gelten erst, wenn Sie „{selectedModel}“ als Übersetzungsdienst wählen und die Auswahl speichern.',
  anonymousNotice: 'Für Bing und Google ist weder ein Übersetzungs-Login noch ein API-Schlüssel erforderlich. Ihre anonymen Endpunkte können Anfragen ablehnen oder einschränken.', targetLanguage: 'Zielsprache',
  targetLanguageHint: 'folgt automatisch der UI-Sprache; Sprachcodes wie zh, en und ja funktionieren ebenfalls.',
  privacy: 'Die erweiterte Begründung wird an den ausgewählten Dienst gesendet. Es kann private Code- oder Konversationsdetails enthalten.',
  translation: 'Übersetzung ansehen', original: 'Original ansehen', retry: 'Erneut versuchen', failed: 'Die Übersetzung ist fehlgeschlagen. Zeigt das Original.',
  translating: 'Argumentation übersetzen', invalidProvider: 'Wählen Sie einen Übersetzungsdienst.', invalidLanguage: 'Geben Sie auto oder einen Sprachcode ein, z. B. zh, en oder ja.',
  overridden: 'Überschrieben', reset: 'Auf Standard zurücksetzen',
  unavailable: 'Übersetzungseinstellungen sind nicht verfügbar.', readOnly: 'Diese Bereitstellung speichert Einstellungen schreibgeschützt.',
  saveFailed: 'Die Bereitstellung hat diese Werte nicht akzeptiert. Sie mussten sie korrigieren.', save: 'Speichern', saving: 'Speichern…',
  copy: 'Kopieren', copied: 'Kopiert', codeTitle: 'Codeblock', wrap: 'Zeilen umbrechen', unwrap: 'Zeilen abwickeln', footnotes: 'Fußnoten',
} satisfies Record<keyof typeof en, string>

/** Russian dictionary, checked against the English keys. */
export const ru = {
  provider: 'Сервис перевода', google: 'Google', bing: 'Bing',
  selectedModel: 'Выбранная модель',
  providerUnavailableOption: '{provider} — сервис недоступен',
  providerUnavailable: 'Сервис моделей отключён. Выберите Bing или Google либо включите сервис моделей.',
  modelFailed: 'Не удалось перевести текст с помощью модели. Показан оригинал. Проверьте учётные данные и модель перевода в cordis.patch.yml.',
  modelNotice: 'Каждый некэшированный фрагмент отправляется отдельно модели перевода, выбранной на этой странице, и провайдер может взимать за это плату. При повторном открытии рассуждений используется сохраненный перевод, если исходный текст, языки, модель и настройки запроса совпадают.',
  modelHint: 'Настройки модели перевода применяются только после того, как вы выберете «{selectedModel}» в качестве сервиса перевода и сохраните изменения.',
  anonymousNotice: 'Bing и Google не требуют для перевода ни входа в аккаунт, ни ключа API. Их анонимные конечные точки могут отклонять или ограничивать запросы.', targetLanguage: 'Целевой язык',
  targetLanguageHint: 'auto — язык интерфейса; также можно указать код языка, например zh, en или ja.',
  privacy: 'Развернутые рассуждения отправляются в выбранный сервис. Они могут содержать закрытый код или детали диалога.',
  translation: 'Посмотреть перевод', original: 'Посмотреть оригинал', retry: 'Повторить', failed: 'Перевод не удался. Показан оригинал.',
  translating: 'Перевод рассуждений', invalidProvider: 'Выберите сервис перевода.', invalidLanguage: 'Введите auto или код языка, например zh, en или ja.',
  overridden: 'Переопределено', reset: 'Вернуть значение по умолчанию',
  unavailable: 'Настройки перевода недоступны.', readOnly: 'В этом развертывании настройки доступны только для чтения.',
  saveFailed: 'Развертывание не приняло эти значения; они оставлены для исправления.', save: 'Сохранить', saving: 'Сохранение…',
  copy: 'Копировать', copied: 'Скопировано', codeTitle: 'Блок кода', wrap: 'Переносить строки', unwrap: 'Не переносить строки', footnotes: 'Сноски',
} satisfies Record<keyof typeof en, string>

/** Portuguese dictionary, checked against the English keys. */
export const pt = {
  provider: 'Serviço de tradução', google: 'Google', bing: 'Bing',
  selectedModel: 'Modelo selecionado',
  providerUnavailableOption: '{provider} — indisponível',
  providerUnavailable: 'O serviço de modelos está desativado. Escolha Bing ou Google ou ative o serviço de modelos.',
  modelFailed: 'A tradução pelo modelo falhou. O original está sendo exibido. Verifique suas credenciais e o modelo de tradução em cordis.patch.yml.',
  modelNotice: 'Cada fragmento sem tradução em cache é enviado separadamente ao modelo de tradução escolhido nesta página. O provedor do modelo pode cobrar por essas solicitações. As traduções salvas são reutilizadas se o texto, os idiomas, o modelo e as configurações da solicitação coincidirem.',
  modelHint: 'As configurações do modelo de tradução só se aplicam depois que você escolhe “{selectedModel}” como serviço de tradução e salva as alterações.',
  anonymousNotice: 'O Bing e o Google não precisam de login de tradução ou chave API. Seus endpoints anônimos podem rejeitar ou limitar solicitações.', targetLanguage: 'Idioma alvo',
  targetLanguageHint: 'auto segue o idioma da UI; códigos de idioma como zh, en e ja também funcionam.',
  privacy: 'O raciocínio expandido é enviado ao serviço selecionado. Pode conter código privado ou detalhes da conversa.',
  translation: 'Ver tradução', original: 'Ver original', retry: 'Tentar novamente', failed: 'A tradução falhou. Mostrando o original.',
  translating: 'Traduzindo o raciocínio', invalidProvider: 'Escolha um serviço de tradução.', invalidLanguage: 'Insira auto ou um código de idioma, como zh, en ou ja.',
  overridden: 'Substituído', reset: 'Redefinir para o padrão',
  unavailable: 'As preferências de tradução não estão disponíveis.', readOnly: 'Esta implantação armazena configurações somente leitura.',
  saveFailed: 'A implantação não aceitou esses valores; eles foram deixados para você corrigir.', save: 'Salvar', saving: 'Salvando…',
  copy: 'Copiar', copied: 'Copiado', codeTitle: 'Bloco de código', wrap: 'Quebrar linhas', unwrap: 'Desembrulhar linhas', footnotes: 'Notas de rodapé',
} satisfies Record<keyof typeof en, string>
