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
  modelRouting: 'Translation may use a different provider or billing account than this conversation. Automatic prefers DeepSeek Flash via your account, then via API key, then the conversation model.',
  modelFailed: 'Model translation failed. Showing the original. Check your credentials and the translation model in cordis.patch.yml.',
  modelNotice: 'Each uncached fragment is sent separately to the configured translation model and may incur provider charges. Reopening reasoning reuses saved results when the text, languages, model and request settings match.',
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
  modelRouting: '翻译可能使用与当前对话不同的模型提供商或计费账号。“自动”优先使用 DeepSeek 账号的 Flash，其次是 API key 的 Flash，最后才使用对话模型',
  modelFailed: '模型翻译失败，已显示原文。请检查凭据和 cordis.patch.yml 中的翻译模型配置',
  modelNotice: '每个未缓存片段都会单独发送给配置的翻译模型，模型提供商可能收取费用。原文、语言、模型和请求设置相同时，重新展开会复用已保存的译文',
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
  modelRouting: '翻訳には会話と異なる提供元や請求先が使われる場合があります。「自動」では、アカウント経由の DeepSeek Flash、API キー経由の Flash、会話モデルの順に選択します。',
  modelFailed: 'モデルによる翻訳に失敗したため、原文を表示しています。認証情報と cordis.patch.yml の翻訳モデル設定を確認してください。',
  modelNotice: 'キャッシュにない各断片は設定された翻訳モデルに個別に送信され、料金が発生する場合があります。原文、言語、モデル、リクエスト設定が同じ場合は保存済みの翻訳を再利用します。',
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
  modelRouting: 'La traducción puede usar un proveedor o una cuenta de facturación distintos a los de la conversación. El modo automático prioriza DeepSeek Flash con tu cuenta, luego con una clave de API y, por último, el modelo de la conversación.',
  modelFailed: 'Falló la traducción con el modelo. Se muestra el original. Revisa tus credenciales y el modelo de traducción en cordis.patch.yml.',
  modelNotice: 'Cada fragmento sin guardar se envía por separado al modelo de traducción configurado y puede generar cargos. Las traducciones guardadas se reutilizan si coinciden el texto, los idiomas, el modelo y los ajustes de la solicitud.',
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
  modelRouting: 'La traduction peut utiliser un autre fournisseur ou compte de facturation que la conversation. Le mode automatique privilégie DeepSeek Flash via votre compte, puis via une clé API, puis le modèle de la conversation.',
  modelFailed: 'La traduction par le modèle a échoué. Le texte original s’affiche. Vérifiez vos identifiants et le modèle de traduction dans cordis.patch.yml.',
  modelNotice: 'Chaque fragment non enregistré est envoyé séparément au modèle de traduction configuré. Des frais peuvent s’appliquer. Les traductions enregistrées sont réutilisées si le texte, les langues, le modèle et les paramètres de requête sont identiques.',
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
  modelRouting: 'Für die Übersetzung können ein anderer Anbieter oder ein anderes Abrechnungskonto als im Gespräch zum Einsatz kommen. Der automatische Modus bevorzugt DeepSeek Flash über Ihr Konto, dann über einen API-Schlüssel und zuletzt das Gesprächsmodell.',
  modelFailed: 'Die Übersetzung mit dem Modell ist fehlgeschlagen. Der Originaltext wird angezeigt. Prüfen Sie Ihre Zugangsdaten und das Übersetzungsmodell in cordis.patch.yml.',
  modelNotice: 'Jeder nicht gespeicherte Abschnitt wird einzeln an das konfigurierte Übersetzungsmodell gesendet. Dafür können Kosten anfallen. Bei gleichem Text, gleichen Sprachen, gleichem Modell und gleichen Anfrageeinstellungen wird die gespeicherte Übersetzung verwendet.',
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
  provider: 'Услуги перевода', google: 'Гугл', bing: 'Бинг',
  selectedModel: 'Выбранная модель',
  providerUnavailableOption: '{provider} — недоступен',
  providerUnavailable: 'Сервис моделей отключён. Выберите Bing или Google либо включите сервис моделей.',
  modelRouting: 'Для перевода могут использоваться другой поставщик или другой платёжный аккаунт, чем в беседе. Автоматический режим выбирает DeepSeek Flash через аккаунт, затем через ключ API и в последнюю очередь модель беседы.',
  modelFailed: 'Не удалось перевести текст с помощью модели. Показан оригинал. Проверьте учётные данные и модель перевода в cordis.patch.yml.',
  modelNotice: 'Каждый несохранённый фрагмент отправляется отдельно настроенной модели перевода. За это может взиматься плата. Если текст, языки, модель и параметры запроса совпадают, используется сохранённый перевод.',
  anonymousNotice: 'Bing и Google не требуют входа в систему для перевода или ключа API. Их анонимные конечные точки могут отклонять или ограничивать запросы.', targetLanguage: 'Целевой язык',
  targetLanguageHint: 'автоматически следует языку пользовательского интерфейса; коды языков, такие как zh, en и ja, также работают.',
  privacy: 'Развернутое обоснование отправляется в выбранную службу. Он может содержать личный код или детали разговора.',
  translation: 'Посмотреть перевод', original: 'Посмотреть оригинал', retry: 'Повторить', failed: 'Перевод не удался. Показываю оригинал.',
  translating: 'Перевод рассуждений', invalidProvider: 'Выберите услугу перевода.', invalidLanguage: 'Введите auto или код языка, например zh, en или ja.',
  overridden: 'Переопределено', reset: 'Сбросить настройки по умолчанию',
  unavailable: 'Настройки перевода недоступны.', readOnly: 'В этом развертывании параметры сохраняются только для чтения.',
  saveFailed: 'Развертывание не приняло эти значения; их оставили вам на исправление.', save: 'Сохранить', saving: 'Сохранение…',
  copy: 'Копировать', copied: 'Скопировано', codeTitle: 'Блок кода', wrap: 'Переносить строки', unwrap: 'Развернуть линии', footnotes: 'Сноски',
} satisfies Record<keyof typeof en, string>

/** Portuguese dictionary, checked against the English keys. */
export const pt = {
  provider: 'Serviço de tradução', google: 'Google', bing: 'Bing',
  selectedModel: 'Modelo selecionado',
  providerUnavailableOption: '{provider} — indisponível',
  providerUnavailable: 'O serviço de modelos está desativado. Escolha Bing ou Google ou ative o serviço de modelos.',
  modelRouting: 'A tradução pode usar um provedor ou uma conta de cobrança diferente da conversa. O modo automático prioriza o DeepSeek Flash pela sua conta, depois por uma chave de API e, por fim, o modelo da conversa.',
  modelFailed: 'A tradução pelo modelo falhou. O original está sendo exibido. Verifique suas credenciais e o modelo de tradução em cordis.patch.yml.',
  modelNotice: 'Cada fragmento sem tradução salva é enviado separadamente ao modelo de tradução configurado e pode gerar cobranças. As traduções salvas são reutilizadas se o texto, os idiomas, o modelo e as configurações da solicitação coincidirem.',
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
