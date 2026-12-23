/** Explicitly enabled billed Flash smoke through the actual native official provider. */
import type { ModuleLoaderV2 } from '@deepseek-ai/cordis-plugin-loader'
import { boot } from '@deepseek-ai/dsh-app-boot'
import AuxiliaryModel from '@deepseek-ai/dsh-auxiliary-model'
import * as ModelSlot from '@deepseek-ai/dsh-auxiliary-model/slot'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import { type SessionId } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import * as JsonlPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import * as Official from '@deepseek-ai/dsh-llm-deepseek-api-key'
import DeepSeekAuth from '@deepseek-ai/dsh-deepseek-auth'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import Translator from '../src/index.ts'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createLiveSession, MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'

const enabled = process.env.DSH_TRANSLATION_DEEPSEEK_LIVE === '1' && (process.env.DEEPSEEK_API_KEY?.length ?? 0) > 0

it.skipIf(!enabled)('translates a small independent billed query with exact Flash and thinking off', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-paid-translation-live-'))
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = root
  let close: (() => Promise<void>) | undefined
  try {
    const configPath = join(root, 'cordis.yml')
    await writeFile(configPath, JSON.stringify([
      { id: 'llm', name: '@deepseek-ai/dsh-llm' },
      { id: 'auxiliary-model', name: '@deepseek-ai/dsh-auxiliary-model' },
      { id: 'auxiliary-model-translation', name: '@deepseek-ai/dsh-auxiliary-model/slot',
        config: { model: { provider: 'deepseek-official', model: 'deepseek-flash' }, reasoningEffort: 'off' } },
      { id: 'sessions', name: '@deepseek-ai/dsh-session-store' },
      { id: 'storage', name: '@deepseek-ai/dsh-session-persistence-jsonl', config: { root: join(root, 'sessions'), compression: 'none' } },
      { id: 'deepseek-auth', name: '@deepseek-ai/dsh-deepseek-auth' },
      { id: 'official-live-owner', name: '@deepseek-ai/dsh-llm-deepseek-api-key' },
      { id: 'translator', name: '@deepseek-ai/dsh-experimental-translator', config: { llmMaxOutputTokens: 128 } },
    ]))
    const modules = new Map<string, unknown>([
      ['@deepseek-ai/dsh-auxiliary-model', AuxiliaryModel],
      ['@deepseek-ai/dsh-auxiliary-model/slot', ModelSlot],
      ['@deepseek-ai/dsh-llm', LlmRuntime], ['@deepseek-ai/dsh-session-store', SessionStore],
      ['@deepseek-ai/dsh-session-persistence-jsonl', JsonlPersistence],
      ['@deepseek-ai/dsh-deepseek-auth', DeepSeekAuth],
      ['@deepseek-ai/dsh-llm-deepseek-api-key', Official], ['@deepseek-ai/dsh-experimental-translator', Translator],
    ])
    const ctx = await boot('paid-translation-live', configPath, [], (host) => {
      const source: ModuleLoaderV2 = {
        version: 'v2', loadCache: new Map(),
        async import(specifier) {
          if (!modules.has(specifier)) throw new Error(`Unexpected live fixture import: ${specifier}`)
          return modules.get(specifier)
        },
        register(): never { throw new Error('Unexpected module hook registration') },
        getOrCreateModuleJob(): never { throw new Error('Unexpected module job creation') },
        resolveSync(): never { throw new Error('Unexpected synchronous module resolution') },
        load(): never { throw new Error('Unexpected module load') },
      }
      host.loader.internal = source
    })
    close = async () => { await ctx.fiber.dispose() }
    await ctx.plugin(MemorySessionDataService)
    const session = await createLiveSession(ctx, { id: brandString<SessionId>('paid-live-translation'), meta: { cwd: root } })
    await using _writer = await ctx.sessionPersistence.create(session.header)
    expect(await ctx.translator.availableProviders()).toContain('llm')
    const result = await ctx.translator.translate(ctx.translator.resolve({ provider: 'llm', text: 'Hello world.',
      targetLanguage: 'zh', sourceLanguage: 'en', sessionId: session.id }))
    expect(result).toContain('世界')
    expect(session.deriveMessages()).toEqual([])
    await using reader = await ctx.sessionPersistence.open(session.id, 'read')
    const events = (await reader.read()).events
    expect(events).toHaveLength(2)
    expect(events[0]).toMatchObject({ type: 'plugin:translator/request', ignorable: true,
      data: { provider: 'deepseek-official', metadata: { modelRequest: { config: {
        provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'off', maxTokens: 128,
      } } } },
    })
    expect(events[1]).toMatchObject({ type: 'plugin:translator/result', ignorable: true, data: { requestSeq: 0, text: result } })
  } finally {
    await close?.()
    if (previousHome === undefined) Reflect.deleteProperty(process.env, 'DSH_HOME')
    else process.env.DSH_HOME = previousHome
    await rm(root, { recursive: true, force: true })
  }
})
