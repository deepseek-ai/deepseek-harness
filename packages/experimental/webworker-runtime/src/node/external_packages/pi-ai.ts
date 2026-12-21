/**
 * Exposes the pi-ai imports needed to mount the adapter without Node transports. Catalog reads yield no
 * models. Request operations must fail explicitly.
 * @see [Use this package](../../../README.md#use-this-package)
 */
import { notImplementedFail } from '../notImplementedFail.ts'

const MODULE = '@earendil-works/pi-ai'

/** Provider factory (unavailable). */
export const createProvider = notImplementedFail(MODULE, 'createProvider')

/** Model-list factory (unavailable). */
export const createModels = notImplementedFail(MODULE, 'createModels')

/** Thinking-level catalog (unavailable). */
export const getSupportedThinkingLevels = notImplementedFail(MODULE, 'getSupportedThinkingLevels')

/** Context-overflow predicate (unavailable). */
export const isContextOverflow = notImplementedFail(MODULE, 'isContextOverflow')

/** Collection of every builtin provider (unavailable). */
export const builtinModels = notImplementedFail(MODULE, 'builtinModels')

/**
 * Preview provider ids, in catalog order. This fixed subset must use valid
 * installed pi-ai identifiers so the adapter can attach authentication metadata.
 */
const BUILTIN_PROVIDER_IDS: readonly string[] = [
  'amazon-bedrock', 'ant-ling', 'anthropic', 'azure', 'baseten', 'cerebras',
  'cloudflare-ai-gateway', 'cloudflare-workers-ai', 'deepseek', 'fireworks', 'github-copilot',
  'google', 'google-vertex', 'groq', 'huggingface', 'kimi-coding', 'minimax', 'minimax-cn',
  'mistral', 'moonshotai', 'moonshotai-cn', 'nvidia', 'openai', 'openai-codex', 'opencode',
  'opencode-go', 'openrouter', 'qwen-token-plan', 'qwen-token-plan-cn',
  'qwen-token-plan-individual', 'qwen-token-plan-individual-cn', 'together',
  'vercel-ai-gateway', 'xai', 'xiaomi', 'xiaomi-token-plan-ams', 'xiaomi-token-plan-cn',
  'xiaomi-token-plan-sgp', 'zai', 'zai-coding-cn',
]

/**
 * Installed catalog providers, read while `llm-pi-ai` activates. `llm-pi-ai`
 * registers the whole catalog as configurable the moment it mounts and rejects
 * an empty registration, so these carry pi-ai's ids instead of being an empty
 * list. Each has the api-key auth marker the adapter filters on, and no
 * models, so every request path lands on a loud symbol above.
 * @returns one entry per builtin provider.
 */
export function builtinProviders(): unknown[] {
  return BUILTIN_PROVIDER_IDS.map(id => ({
    id,
    name: id,
    auth: { apiKey: { type: 'api-key' } },
    models: [],
  }))
}

/**
 * Models of one installed catalog provider.
 * @returns no models.
 */
export function getBuiltinModels(): unknown[] {
  return []
}

/**
 * Models of every type of one installed catalog provider.
 * @returns no models.
 */
export function getAllBuiltinModels(): unknown[] {
  return []
}

/** Anthropic messages API binding (unavailable). */
export const anthropicMessagesApi = notImplementedFail(MODULE, 'anthropicMessagesApi')

/** Google generative AI binding (unavailable). */
export const googleGenerativeAIApi = notImplementedFail(MODULE, 'googleGenerativeAIApi')

/** OpenAI completions API binding (unavailable). */
export const openAICompletionsApi = notImplementedFail(MODULE, 'openAICompletionsApi')

/** OpenAI responses API binding (unavailable). */
export const openAIResponsesApi = notImplementedFail(MODULE, 'openAIResponsesApi')

/** Request image token estimator (unavailable). */
export const estimateTextAndImageContentTokens = notImplementedFail(MODULE, 'estimateTextAndImageContentTokens')

/** CommonJS interop marker: the worker loader hands `default` to default imports. */
export const __esModule = true

/** CommonJS default export: the members `require()` hands a caller of this module. */
export default {
  createProvider, createModels, getSupportedThinkingLevels, isContextOverflow, builtinModels, builtinProviders,
  getBuiltinModels, getAllBuiltinModels, anthropicMessagesApi, googleGenerativeAIApi, openAICompletionsApi, openAIResponsesApi,
  estimateTextAndImageContentTokens,
}
