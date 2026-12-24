/** Anonymous or auxiliary-model translation with durable Session results. */
import { Context, Service } from '@deepseek-ai/cordis'
import { AuxiliaryModel, type AuxiliarySlot } from '@deepseek-ai/dsh-auxiliary-model'
import z from '@deepseek-ai/schemastery'
import type { TranslationProvider, TranslationRequest, TranslationSpec } from './types.ts'
import { TranslationError } from './error.ts'
import { anonymousRecipe, translateText } from './provider.ts'
import { TranslationStorage } from './storage.ts'
import { addAbortListener } from 'node:events'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import { translateWithAuxiliaryModel } from './llm.ts'
import type { TranslationIdentity } from './types.ts'

export type * from './types.ts'
export { TranslationError } from './error.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Experimental text translator with optional durable Session reuse. */
    translator: Translator
  }
}

/** Routing and bounds for anonymous requests and independent auxiliary-model translation. */
export interface Config {
  /** Provider selected when a consumer omits it. */
  provider: TranslationProvider
  /** Google-compatible anonymous translation endpoint. */
  googleEndpoint: string
  /** Bing-compatible Microsoft Edge browser translation endpoint. */
  bingEndpoint: string
  /** Deadline covering the request and complete response body, in milliseconds. */
  timeoutMs: number
  /** Maximum UTF-16 code units per request; at least two to admit one supplementary-plane character. */
  maxTextChars: number
  /** Maximum anonymous JSON-body bytes or retained UTF-8 model output, including reasoning. */
  maxResponseBytes: number
  /** Deadline for auxiliary route selection, storage, and complete translation output, in milliseconds. */
  llmTimeoutMs: number
  /** Requested output-token cap for independent auxiliary translation. */
  llmMaxOutputTokens: number
}

function endpoint(value: string): string {
  const url = new URL(value)
  if (!['http:', 'https:'].includes(url.protocol) || url.username !== '' || url.password !== '' || url.hash !== '') {
    throw new Error('Translation endpoint must be an HTTP(S) URL without credentials or a fragment')
  }
  return url.href
}

const DEFAULT_LLM_TIMEOUT_MS = 60_000
const DEFAULT_LLM_MAX_OUTPUT_TOKENS = 8192

/** One Host service with explicit routing, cancellation and quiescent unload. */
export default class Translator extends Service {
  /**
   * Explain how to preserve the billing provider when a profile selects a retired translation service.
   * @param schema - fresh translator or consumer configuration schema with a provider field.
   */
  static explainRetiredProvider(schema: z): void {
    const standard = schema['~standard']
    Object.defineProperty(schema, '~standard', {
      value: {
        ...standard,
        validate(value: unknown) {
          if (typeof value === 'object' && value !== null && 'provider' in value
            && (value.provider === 'deepseek-account' || value.provider === 'deepseek-official')) {
            return { issues: [{
              path: ['provider'],
              message: 'Set provider to llm. In the auxiliary-model-translation entry, '
                + `set config.model.provider to ${value.provider}, config.model.model to deepseek-flash and config.reasoningEffort to 'off'.`,
            }] }
          }
          return standard.validate(value)
        },
      },
    })
  }

  static Config = z.object({
    provider: z.union(['google', 'bing', 'llm'] as const).default('bing'),
    googleEndpoint: z.transform(z.string(), endpoint).default('https://translate.googleapis.com/translate_a/single'),
    bingEndpoint: z.transform(z.string(), endpoint).default('https://edge.microsoft.com/translate/translatetext'),
    timeoutMs: z.natural().min(1).max(2_147_483_647).default(10_000),
    maxTextChars: z.natural().min(2).default(4_000),
    maxResponseBytes: z.natural().min(1).default(1024 * 1024),
    llmTimeoutMs: z.natural().min(1).max(2_147_483_647).default(DEFAULT_LLM_TIMEOUT_MS),
    llmMaxOutputTokens: z.natural().min(1).default(DEFAULT_LLM_MAX_OUTPUT_TOKENS),
  })

  static { this.explainRetiredProvider(this.Config) }

  private readonly lifetime = new AbortController()
  private readonly pending = new Set<Promise<void>>()
  private readonly storage: TranslationStorage
  private readonly slot: AuxiliarySlot

  constructor(ctx: Context, private readonly config: Config) {
    if (('deepseekTimeoutMs' in config && config.deepseekTimeoutMs !== DEFAULT_LLM_TIMEOUT_MS)
      || ('deepseekMaxOutputTokens' in config && config.deepseekMaxOutputTokens !== DEFAULT_LLM_MAX_OUTPUT_TOKENS)) {
      throw new TranslationError('TRANSLATION_INVALID_CONFIG',
        'Replace deepseekTimeoutMs with llmTimeoutMs and deepseekMaxOutputTokens with llmMaxOutputTokens in the translator configuration.')
    }
    super(ctx, 'translator')
    this.storage = new TranslationStorage(ctx)
    this.slot = AuxiliaryModel.bindSlot(ctx, {
      id: 'translation', defaultModel: 'auxiliary', defaultEffort: 'lowest',
      label: { en: 'Translation', zh: '翻译', ja: '翻訳', es: 'Traducción', fr: 'Traduction', de: 'Übersetzung', ru: 'Перевод', pt: 'Tradução' },
    })
    ctx.effect(() => async () => {
      this.lifetime.abort(new Error('Translator service disposed'))
      await Promise.allSettled(this.pending)
    })
  }

  /** Maximum UTF-16 code units accepted by one provider request. */
  get maxTextChars(): number { return this.config.maxTextChars }

  /**
   * Inspect mounted translation mechanisms without model discovery or inference.
   * @param signal - optional caller cancellation, combined with service disposal.
   * @returns anonymous choices and Selected model when the LLM service is mounted.
   */
  availableProviders(signal?: AbortSignal): Promise<readonly TranslationProvider[]> {
    return Promise.resolve().then<readonly TranslationProvider[]>(() => {
      this.signal(signal)
      return this.ctx.get('llm') === undefined ? ['bing', 'google'] : ['bing', 'google', 'llm']
    })
  }

  /**
   * Resolve provider and source-language defaults without sending text.
   * @param request - consumer text, destination and optional routing choices.
   * @returns a complete specification; exceeding `maxTextChars` throws `TRANSLATION_TEXT_LIMIT`.
   */
  resolve(request: TranslationRequest): TranslationSpec {
    this.lifetime.signal.throwIfAborted()
    this.assertTextLimit(request.text)
    const provider = request.provider ?? this.config.provider
    const base = { text: request.text, targetLanguage: request.targetLanguage, sourceLanguage: request.sourceLanguage ?? 'auto' }
    switch (provider) {
      case 'google':
      case 'bing': return { ...base, provider, ...request.sessionId === undefined ? {} : { sessionId: request.sessionId } }
      case 'llm': {
        if (request.sessionId === undefined) throw new TranslationError('TRANSLATION_SESSION_REQUIRED', 'Model translation requires a durable Session')
        return { ...base, provider, sessionId: request.sessionId }
      }
      /* v8 ignore next -- TranslationProvider is a closed union validated by Config or Remote request admission. */
      default: return assertNever(provider)
    }
  }

  /**
   * Translate one resolved specification; the selected provider receives its text.
   * @param spec - complete routing and language choices from `resolve()`.
   * @param signal - optional caller cancellation, combined with service disposal.
   * @returns translated plain text, durably retained before return when a Session is supplied.
   * An uncached supplied Session must be active; otherwise rejects with `TRANSLATION_SESSION_INACTIVE` before dispatch.
   * Rejects provider/storage/limit failures and preserves cancellation reasons.
   */
  async translate(spec: TranslationSpec, signal?: AbortSignal): Promise<string> {
    this.assertTextLimit(spec.text)
    const combined = this.signal(signal)
    const task = Promise.resolve().then(() => {
      switch (spec.provider) {
        case 'google':
        case 'bing': {
          const identity: TranslationIdentity = { provider: spec.provider, text: spec.text, sourceLanguage: spec.sourceLanguage,
            targetLanguage: spec.targetLanguage, recipe: anonymousRecipe(spec.provider, this.config) }
          return spec.sessionId === undefined ? translateText(spec, this.config, combined)
            : this.storage.run(this.storage.capture(spec.sessionId, combined), identity, async (log) => {
              const requestSeq = await log.request(identity)
              combined.throwIfAborted()
              const text = await translateText(spec, this.config, combined)
              combined.throwIfAborted()
              await log.result(requestSeq, text)
              return text
            })
        }
        case 'llm': return translateWithAuxiliaryModel(this.ctx, this.slot, spec, this.config, combined, (work) => { this.track(work) }, this.storage)
        /* v8 ignore next -- TranslationSpec has a closed provider union resolved before same-process dispatch. */
        default: return assertNever(spec)
      }
    })
    this.track(task)
    return await new Promise<string>((resolve, reject) => {
      const listener = addAbortListener(combined, () => {
        // Preserve the caller's arbitrary abort reason while accepted work remains owned until settlement.
        // oxlint-disable-next-line typescript/prefer-promise-reject-errors
        reject(combined.reason)
      })
      void task.then(resolve, reject).finally(() => { listener[Symbol.dispose]() })
    })
  }

  private signal(caller?: AbortSignal): AbortSignal {
    this.lifetime.signal.throwIfAborted()
    const signal = caller === undefined ? this.lifetime.signal : AbortSignal.any([caller, this.lifetime.signal])
    signal.throwIfAborted()
    return signal
  }

  private track(work: Promise<unknown>): void {
    const settled = work.then(() => {}, () => {})
    this.pending.add(settled)
    void settled.then(() => { this.pending.delete(settled) })
  }

  private assertTextLimit(text: string): void {
    if (text.length > this.config.maxTextChars) {
      throw new TranslationError('TRANSLATION_TEXT_LIMIT', `Translation text exceeds ${this.config.maxTextChars} UTF-16 code units`)
    }
  }
}
