/** The standalone SDK-minimal bundle's complete declared Cordis tree. */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { parseEntryYaml } from '@deepseek-ai/cordis-plugin-include'

function packageName(specifier: string): string {
  return specifier.startsWith('@') ? specifier.split('/').slice(0, 2).join('/') : specifier.split('/')[0]!
}

describe('dsh-sdk-minimal bundle', () => {
  it('declares one standalone allowlisted tree with every row dependency', () => {
    const root = fileURLToPath(new URL('..', import.meta.url))
    const manifest = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>
      dsh?: { bundle?: { patch?: string } }
    }
    expect(manifest.dsh?.bundle?.patch).toBe('./cordis.patch.yml')
    const patches = parseEntryYaml(readFileSync(resolve(root, manifest.dsh!.bundle!.patch!), 'utf8')) as Array<{ insert?: Array<{ id?: string; inject?: string[]; name?: string; config?: Record<string, unknown>; disabled?: unknown }> }>
    expect(patches).toHaveLength(1)
    const rows = patches[0]?.insert ?? []
    expect(rows.map(row => [row.id, row.name])).toEqual([
      ['sdk-app-startup', '@deepseek-ai/dsh-sdk-app'],
      ['sdk-jsonrpc-server', '@deepseek-ai/dsh-sdk-jsonrpc-server'],
      ['deepseek-llm-api-extensions', '@deepseek-ai/dsh-deepseek-llm-api-extensions'],
      ['session-log-deepseek', '@deepseek-ai/dsh-session-log-deepseek'],
      ['plugin-package-inventory-deepseek', '@deepseek-ai/dsh-plugin-package-inventory-deepseek'],
      ['deepseek-auth', '@deepseek-ai/dsh-deepseek-auth'],
      ['llm-deepseek', '@deepseek-ai/dsh-llm-deepseek-api-key'],
      ['sandbox', '@deepseek-ai/dsh-sandbox-local'],
      ['filesystem', '@deepseek-ai/dsh-fs-local'],
      ['attachment-local', '@deepseek-ai/dsh-attachment-local'],
      ['tool-fs', '@deepseek-ai/dsh-tool-fs'],
      ['working-directory', '@deepseek-ai/dsh-working-directory'],
      ['working-directory-context', '@deepseek-ai/dsh-working-directory-context'],
      ['session-projection', '@deepseek-ai/dsh-session-projection'],
      ['token-meter', '@deepseek-ai/dsh-token-meter'],
      ['compaction-basic', '@deepseek-ai/dsh-compaction-basic'],
      ['image-offload', '@deepseek-ai/dsh-compaction-image-offload'],
      ['sandbox-policy', '@deepseek-ai/dsh-sandbox-policy'],
      ['subprocess', '@deepseek-ai/dsh-subprocess-local'],
      ['pty', '@deepseek-ai/dsh-terminal'],
      ['terminal-bash', '@deepseek-ai/dsh-terminal-bash'],
      ['terminal-pwsh', '@deepseek-ai/dsh-terminal-bash'],
      ['timer', '@deepseek-ai/cordis-plugin-timer'],
      ['llm', '@deepseek-ai/dsh-llm'],
      ['session', '@deepseek-ai/dsh-session-store'],
      ['session-title', '@deepseek-ai/dsh-session-title'],
      ['system-prompt', '@deepseek-ai/dsh-system-prompt'],
      ['tools', '@deepseek-ai/dsh-tools'],
      ['tool-registry-native', '@deepseek-ai/dsh-tool-registry-native'],
      ['mcp-resources', '@deepseek-ai/dsh-mcp-resources'],
      ['agent', '@deepseek-ai/dsh-agent'],
      ['llm-retry', '@deepseek-ai/dsh-llm-retry'],
      ['jobs', '@deepseek-ai/dsh-jobs-local'],
      ['agent-loop', '@deepseek-ai/dsh-agent-loop'],
      ['persistent-bash', '@deepseek-ai/dsh-tool-bash-persistent'],
      ['persistent-pwsh', '@deepseek-ai/dsh-tool-pwsh-persistent'],
      ['sessions', '@deepseek-ai/dsh-session-persistence-jsonl'],
      ['session-data-persisted', '@deepseek-ai/dsh-session-data-persisted'],
      ['session-checkpoint-policy', '@deepseek-ai/dsh-session-checkpoint-policy'],
    ])
    expect(rows.find(row => row.id === 'sdk-app-startup')?.config).toEqual({ profile: 'sdk-minimal' })
    expect(rows.find(row => row.id === 'sdk-jsonrpc-server')).toMatchObject({
      inject: ['sdkAppStartup', 'loader'],
      config: { maxTokensAsSuccess: false },
    })
    expect(rows.find(row => row.id === 'llm-deepseek')?.config).toEqual({
      apiKeyEnv: 'DEEPSEEK_API_KEY',
      defaultContextWindow: { __jsExpr: 'Number(process.env.DSH_CONTEXT_WINDOW ?? 1000000)' },
      streamIdleTimeoutMs: 172800000,
    })
    expect(rows.find(row => row.id === 'system-prompt')?.config).toEqual({
      includeHarnessIdentity: false,
      includeRuntimeContext: false,
      personaPrefix: { __jsExpr: "process.env.DSH_SYSTEM_PROMPT ?? 'You are a helpful software engineer assistant.'" },
    })
    expect(rows.find(row => row.id === 'agent-loop')?.config).toBeUndefined()
    expect(rows.find(row => row.id === 'tool-fs')?.config).toEqual({ read: false, readImage: true, write: false, edit: false })
    expect(rows.find(row => row.id === 'compaction-basic')?.config).toBeUndefined()
    expect(rows.find(row => row.id === 'terminal-bash')).toMatchObject({
      disabled: { __jsExpr: "process.platform === 'win32'" },
    })
    expect(rows.find(row => row.id === 'terminal-pwsh')).toMatchObject({
      disabled: { __jsExpr: "process.platform !== 'win32'" },
      config: { shellDialect: 'pwsh', timeoutMs: 300000 },
    })
    expect(Object.keys(manifest.dependencies ?? {}).sort()).toEqual(
      [...new Set(rows.map(row => row.name).filter((name): name is string => name !== undefined).map(packageName))].sort(),
    )
  })
})
