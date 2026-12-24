/** Agent-scoped raw CUA and persistent program tool registrations. */
import { extname } from 'node:path'
import type { Context, Fiber } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createScope, type Scope, type ScopeKey } from '@deepseek-ai/dsh-scope'
import NodePtcRuntime from '@deepseek-ai/dsh-ptc-runtime-node'
import { PtcToolRegistry } from '@deepseek-ai/dsh-tool-registry-ptc'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { longEdgeDimensions, type ImageAttachmentRef, type ImageRequestTarget } from '@deepseek-ai/dsh-attachment'
import type { SkillCandidate, SkillProvider } from '@deepseek-ai/dsh-skill'
import type { PromptSection } from '@deepseek-ai/dsh-system-prompt'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type {} from '@deepseek-ai/dsh-working-directory'
import type { CuaConfig } from './index.ts'
import type { CuaScreenshotTargetConfig } from './config.ts'
import { CUA_PROMPT_SECTION_NAME } from './guidance.ts'
import {
  COMPUTER_USE_API_ONLY_DESCRIPTION,
  COMPUTER_USE_DISCLOSURE_DESCRIPTION,
  COMPUTER_USE_SKILL_DESCRIPTION,
  COMPUTER_USE_SKILL_NAME,
  COMPUTER_USE_SKILL_PROVIDER,
  readComputerUseRules,
} from './skill.ts'

const programDescription = 'Run a TypeScript program to observe and operate desktop applications. '
  + 'The global cua object is ready to use; retain application and window objects across calls. '
  + 'Call other session tools directly outside cua_run_code. '
  + 'Use inspect(...values) to display selected text and images.'

/** Host control over the dedicated `cua_run_code` environments; registered as `ctx.cuaPrograms`. */
export interface CuaPrograms {
  /**
   * Release one Agent's retained program environment with the dedicated runtime's owner release. The program
   * process exits, a program of that Agent that is still running fails as aborted, and the next `cua_run_code`
   * call starts a fresh process that re-creates the `cua` global. The Agent, its application grants and native
   * connection, and the desktop applications themselves are unaffected. Held input is released. The runtime rejects that Agent's
   * programs until the release settles, so the caller holds them back; after a failed release it rejects them
   * until a later release succeeds. Resolves when no environment exists.
   * @param agent - Agent whose `cua_run_code` state owner is released.
   * @returns Completion after the process has exited, its output has drained, and held-input cleanup has settled.
   * @throws When environment or input cleanup fails, reporting both causes if both fail.
   */
  release(agent: Agent): Promise<void>
  /**
   * Release the Agent's tracked input while retaining its program variables and application grants.
   * Providers without held-input state support retain their existing cancellation behavior.
   * @param agent - Owner of the input to release.
   * @returns Completion after native acknowledgement, or rejection when cleanup is unconfirmed.
   */
  releaseInputs(agent: Agent): Promise<void>
  /**
   * Request-image target the provider delivered for a stored screenshot when `screenshotTarget` is configured.
   * A host that forwards screenshots outside a model request reads the same request version with it, so the
   * image a caller sees matches the coordinate space the provider mapped.
   * @param image - Durable screenshot attachment from a `cua` result.
   * @returns The fixed target, or undefined when the Agent's model route selects the delivered version.
   */
  screenshotRequestTarget(image: ImageAttachmentRef): ImageRequestTarget | undefined
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Present while the CUA provider owns a dedicated program runtime. */
    cuaPrograms: CuaPrograms
  }
}

/**
 * Project a configured screenshot target onto one stored image.
 * @param configured - Validated `screenshotTarget`.
 * @param image - Durable normalized screenshot.
 * @returns Maximum screenshot dimensions, with the configured byte value as both the hard limit and the soft target.
 */
export function fixedScreenshotTarget(configured: CuaScreenshotTargetConfig, image: ImageAttachmentRef): ImageRequestTarget {
  return {
    ...longEdgeDimensions(image.width, image.height, configured.longEdge), maxImageBytes: configured.maxBytes,
    imageTargetBytes: configured.maxBytes,
  }
}

const CUA_SKILL_RANK = 250

function registerComputerUseProvider(
  ctx: Context,
  rules: string | undefined,
  getApiGuidance: () => string,
  isDisclosing: () => boolean,
  fallbackToRules: boolean,
): () => void {
  const includeRules = rules !== undefined
  return ctx.skills.registerProvider((): SkillProvider => ({
    name: COMPUTER_USE_SKILL_PROVIDER,
    list: () => {
      const disclosing = isDisclosing()
      if (!disclosing && (!fallbackToRules || !includeRules)) return Promise.resolve([])
      let description: string
      if (disclosing) {
        description = includeRules ? COMPUTER_USE_DISCLOSURE_DESCRIPTION : COMPUTER_USE_API_ONLY_DESCRIPTION
      } else {
        description = COMPUTER_USE_SKILL_DESCRIPTION
      }
      return Promise.resolve([{
        name: COMPUTER_USE_SKILL_NAME,
        description,
        invocation: { modelInvocable: true, userInvocable: includeRules },
        provider: COMPUTER_USE_SKILL_PROVIDER,
        source: 'runtime',
        rank: CUA_SKILL_RANK,
        locator: COMPUTER_USE_SKILL_NAME,
      } satisfies SkillCandidate])
    },
    get: (entry) => {
      const { rank: _rank, locator: _locator, ...summary } = entry
      const api = getApiGuidance().trim()
      let content: string
      if (isDisclosing()) {
        content = rules !== undefined ? `# CUA API reference and platform rules\n\n${api}\n\n${rules}` : api
      } else {
        content = rules ?? ''
      }
      return Promise.resolve({ ...summary, content })
    },
  }))
}

/**
 * Register raw CUA for Agents on the configured preset and a persistent program tool for every other Agent,
 * including Agents without a preset and compositions without a preset registry.
 * @param ctx Provider context owning native calls and registrations.
 * @param config Validated preset selection and dedicated runtime bounds.
 * @param tool Internal native tool; Agents off the configured preset can reach it only through the program.
 * @param guidance Raw-tool operation instructions for the configured preset.
 * @param programGuidance Operation instructions available inside cua_run_code.
 * @param releaseInputs Release tracked input on cancellation or environment reset.
 * @returns Exact registration disposer, draining programs before native resources can close.
 */
export function installCuaTools(
  ctx: Context, config: CuaConfig, tool: ToolDefinition, guidance: string, programGuidance: string,
  releaseInputs: (agent: Agent) => Promise<void>,
): () => void | Promise<void> {
  // PTC publishes the installed JS entry; automatic CUA initialization follows the Host's code format.
  const ptcBridgeUrl = JSON.stringify(new URL('../lib/bridge.js', import.meta.url).href)
  const programBridgeUrl = JSON.stringify(new URL(`./bridge${extname(new URL(import.meta.url).pathname)}`, import.meta.url).href)
  const prompt = { retirement: 'The CUA instructions no longer apply.', name: CUA_PROMPT_SECTION_NAME, order: ctx.systemPrompt.getSectionOrder('TOOL_COMPUTER_USE') }
  const rawText = (): string => {
    const runtime = ctx.get('ptcRuntime')
    if (runtime === undefined) return guidance
    return `${guidance}

${runtime.retainsState
  ? 'In persistent PTC, use the host-provided bridge initialization once and retain the returned objects; cua comes from that bridge and is not a preinstalled global.'
  : 'If using per-call PTC, include the bridge initialization at the start of every program before using cua; variables and objects do not persist between calls.'}

${runtime.retainsState ? 'Persistent' : 'Per-call'} PTC initialization:

\`\`\`ts
var { connectCua } = await import(${ptcBridgeUrl});
var cua = connectCua(() => tools.cua);
\`\`\``
  }
  const canDisclose = (scope: Context, target?: ScopeKey): boolean =>
    config.progressiveDisclosure && scope.get('skills') !== undefined && scope.tools.getRegistration('skill', target) !== undefined
  const skillCallHint = (scope: Context, target?: ScopeKey): string =>
    scope.tools.get('skill', target) !== undefined ? 'skill({ name: "computer-use" })' : 'inspect(await tools.skill({ name: "computer-use" }))'
  const rawInstructions = (scope: Context): PromptSection => ({
    ...prompt,
    interpolate: false,
    text: ({ agent, scope: assembleScope }) => {
      const target = agent ?? assembleScope
      if (!canDisclose(scope, target)) return rawText()
      return scope.tools.get('skill', target) !== undefined
        ? 'Use cua to observe and operate native applications. The cua API reference and platform rules are NOT in this prompt; before using cua, you MUST call skill({ name: "computer-use" }) to load them.'
        : 'Use cua inside run_code to observe and operate native applications. The cua API reference, bridge initialization, and platform rules are NOT in this prompt; before using cua, you MUST call inspect(await tools.skill({ name: "computer-use" })) to load them.'
    },
  })
  const programInstructions = (scope: Context): PromptSection => ({
    ...prompt,
    interpolate: false,
    text: ({ agent, scope: assembleScope }) => {
      const target = agent ?? assembleScope
      return canDisclose(scope, target)
        ? `Use cua_run_code (with preinstalled global cua) to observe and operate native applications. The cua API reference and platform rules are NOT in this prompt; before calling cua_run_code, you MUST call ${skillCallHint(scope, target)} to load them.`
        : programGuidance
    },
  })
  const mountCuaSkill = (scope: Context, getContent: () => string, agent?: Agent): Fiber | undefined => {
    if (!config.progressiveDisclosure) return undefined
    return scope.inject(['skills'], (skillCtx) => {
      const computerUseRules = config.offerSkill ? readComputerUseRules() : undefined
      skillCtx.effect(() => registerComputerUseProvider(
        skillCtx,
        computerUseRules,
        getContent,
        () => canDisclose(scope, agent),
        agent === undefined,
      ), 'cua.skill')
      skillCtx.on('system-prompt/assemble', async (_assembly, context, next) => {
        const nextAssembly = await next()
        if (!canDisclose(scope, context.agent)) return nextAssembly
        const targetScope = context.agent ?? context.scope
        const listed = await skillCtx.skills.list(targetScope === undefined ? {} : { scope: targetScope })
        const resolved = listed.find(summary => summary.name === COMPUTER_USE_SKILL_NAME)
        if (resolved?.provider === COMPUTER_USE_SKILL_PROVIDER && resolved.invocation.modelInvocable) return nextAssembly
        return {
          ...nextAssembly,
          sections: nextAssembly.sections.map(section =>
            section.name === CUA_PROMPT_SECTION_NAME ? { ...section, text: getContent().trim() } : section),
        }
      })
    })
  }
  // Raw mode registers the native tool; program mode includes the private registry that offers cua_run_code.
  const register = (scope: Context, source: ToolDefinition | PtcToolRegistry, instructions: PromptSection): (() => void) => {
    const removeTool = source instanceof PtcToolRegistry ? scope.tools.include(source) : scope.tools.register(source)
    try {
      const removePrompt = scope.systemPrompt.section(instructions)
      return () => { try { removePrompt() } finally { removeTool() } }
    } catch (error) { removeTool(); throw error }
  }
  if (config.agentPreset === false) {
    const skillFiber = mountCuaSkill(ctx, rawText)
    const remove = register(ctx, tool, rawInstructions(ctx))
    return async () => { try { await skillFiber?.dispose() } finally { remove() } }
  }
  return ctx.inject(['tools', 'agents', 'systemPrompt'], (base) => {
    const scopes = new Map<Agent, {
      scope: Scope
      skillContent: () => string
      current?: { source: ToolDefinition | PtcToolRegistry; remove: () => void }
    }>()
    let program: PtcToolRegistry | undefined
    let programs: Fiber | undefined
    let closing = false
    // The preset registry is optional; while none is mounted no Agent runs the configured preset.
    const modeOf = (agent: Agent): 'raw' | 'program' =>
      base.get('agentPresets')?.composedPreset(agent.ctx) === config.agentPreset ? 'raw' : 'program'
    const sync = (agent: Agent): void => {
      const mode = modeOf(agent)
      const source = mode === 'raw' ? tool : program
      let entry = scopes.get(agent)
      if (entry?.current?.source === source) return
      if (entry?.current !== undefined) { entry.current.remove(); delete entry.current }
      if (source === undefined) return
      const skillContent = mode === 'raw' ? rawText : () => programGuidance
      if (entry === undefined) {
        const scope = createScope(agent.ctx, agent)
        const active = { scope, skillContent }
        entry = active
        scopes.set(agent, active)
        scope.ctx.effect(() => () => { scopes.delete(agent) }, 'cua.agent-tools')
        mountCuaSkill(scope.ctx, () => active.skillContent(), agent)
      } else {
        entry.skillContent = skillContent
      }
      const remove = register(
        entry.scope.ctx,
        source,
        mode === 'raw' ? rawInstructions(entry.scope.ctx) : programInstructions(entry.scope.ctx),
      )
      entry.current = { source, remove }
    }
    const syncAll = (): void => { for (const agent of base.agents.list()) sync(agent) }
    // A preset or registry change updates each Agent separately, so one failed registration leaves the others current.
    const resync = (agent: Agent): void => {
      try { sync(agent) } catch (error) { base.logger.warn(`CUA tool scope update failed: ${String(error)}`) }
    }
    const resyncAll = (): void => { for (const agent of base.agents.list()) resync(agent) }
    base.effect(function* () {
      yield async () => { await Promise.all([...scopes.values()].map(({ scope }) => scope.dispose())) }
      const runtimeCtx = base.isolate('ptcRuntime')
      const runtime = runtimeCtx.plugin(NodePtcRuntime, config.standaloneRunCode.runtime)
      yield runtime.dispose
      const initializer = runtimeCtx.plugin({
        name: 'cua-program-initializer', inject: ['ptcRuntime'],
        apply(owner: Context) {
          owner.effect(function* () {
            yield owner.ptcRuntime.registerEnvironmentInitializer(
              `globalThis.cua = (await import(${programBridgeUrl})).connectCua(() => tools.cua);`,
            )
            const child = owner.plugin({
              name: 'cua-program-tools', inject: ['ptcRuntime', 'tools', 'workingDirectory'],
              apply(consumer: Context) {
                const registry = new PtcToolRegistry(consumer, {
                  name: 'cua_run_code', description: programDescription, runtime: consumer.ptcRuntime,
                  config: config.standaloneRunCode.executor,
                })
                consumer.effect(() => registry.register(tool), 'cua.program-binding')
                // Hosts without a model (MCP frontends) end an Agent's environment with the runtime's owner release.
                consumer.provide('cuaPrograms', {
                  release: async (agent: Agent) => {
                    try { await consumer.ptcRuntime.release(agent) }
                    catch (error) {
                      try { await releaseInputs(agent) }
                      catch (cleanup) {
                        throw new AggregateError([error, cleanup], `Environment release failed: ${String(error)}. Held-input cleanup failed: ${String(cleanup)}`)
                      }
                      throw error
                    }
                    await releaseInputs(agent)
                  },
                  releaseInputs,
                  screenshotRequestTarget: image => config.screenshotTarget === undefined
                    ? undefined : fixedScreenshotTarget(config.screenshotTarget, image),
                } satisfies CuaPrograms)
                consumer.effect(function* () {
                  yield () => {
                    if (program !== registry) return
                    program = undefined
                    syncAll()
                  }
                  program = registry
                  syncAll()
                }, 'cua.program-publication')
              },
            })
            programs = child
            yield () => { programs = undefined }
            yield child.dispose
          }, 'cua.environment-initializer')
        },
      })
      yield initializer.dispose
      yield base.on('agent/created', async ({ agent }) => {
        if (closing) return
        if (modeOf(agent) === 'program') {
          if (runtime.uid !== null) await runtime.await()
          await initializer.await()
          await programs?.await()
          // oxlint-disable-next-line typescript/no-unnecessary-condition -- Provider teardown can run while readiness awaits.
          if (closing) return
          if (modeOf(agent) === 'program' && program === undefined) {
            throw new Error('CUA program tool is unavailable; restore its private runtime and workingDirectory services, or reload the provider')
          }
        }
        sync(agent)
      })
      yield base.on('agent-preset/selected', (id) => {
        const agent = base.agents.get(id)
        if (agent !== undefined) resync(agent)
      })
      yield base.inject(['agentPresets'], (registry) => {
        registry.effect(() => () => { if (!closing) resyncAll() }, 'cua.preset-registry')
        resyncAll()
      }).dispose
      yield () => {
        closing = true
        program = undefined
        for (const entry of scopes.values()) {
          entry.current?.remove()
          delete entry.current
        }
      }
      syncAll()
    }, 'cua.program-runtime')
  }).dispose
}
