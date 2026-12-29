/** Agent-scoped raw CUA and persistent program tool registrations. */
import { extname } from 'node:path'
import type { Context, Fiber, FiberState } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { scopeOf, scopeParentOf, type ScopeKey } from '@deepseek-ai/dsh-scope'
import NodePtcRuntime from '@deepseek-ai/dsh-ptc-runtime-node'
import { PtcToolRegistry } from '@deepseek-ai/dsh-tool-registry-ptc'
import type { PtcRuntime } from '@deepseek-ai/dsh-ptc-runtime'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { AgentToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'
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
  registerComputerUseSkill,
} from './skill.ts'

/** Value mirror of the `FiberState.FAILED` const enum member, which has no runtime object to import. */
const FIBER_FAILED = 3 as FiberState.FAILED

const programDescription = 'Run a TypeScript program to observe and operate desktop applications. '
  + 'The global cua object is ready to use; retain application and window objects across calls. '
  + 'Call other session tools directly outside cua_run_code. '
  + 'Use inspect(...values) to display selected text and images.'

/** Tool binding and initializer statement merged onto `globalThis.cua` inside `cua_run_code`. */
export interface CuaProgramExtension {
  /** Private tool binding registered inside the `cua_run_code` tool registry. */
  readonly tool: ToolDefinition
  /**
   * JavaScript statement evaluated after `globalThis.cua` is initialized inside `cua_run_code`.
   * May use top-level `await` and replace `globalThis.cua` using `tools.<tool.name>`.
   */
  readonly initializer: string
}

/** Host control over the dedicated `cua_run_code` environments; registered as `ctx.cuaPrograms`. */
export interface CuaPrograms {
  /**
   * Release one Agent's retained program environment with the dedicated runtime's owner release. The program
   * process exits, a program of that Agent that is still running fails as aborted, and the next `cua_run_code`
   * call starts a fresh process that re-creates the `cua` global. The Agent, its application grants and native
   * connection, and the desktop applications themselves are unaffected. Held input is released. The runtime rejects that Agent's
   * programs until the release settles, so the caller holds them back; after a failed release it rejects them
   * until a later release succeeds. Release remains available while workingDirectory reloads. During runtime teardown,
   * release still waits for the Agent's process to exit.
   * Resolves when no environment exists.
   * @param agent - Agent whose `cua_run_code` state owner is released.
   * @returns Completion after the process has exited, its output has drained, and held-input cleanup has settled.
   * @throws When environment or input cleanup fails, reporting both causes if both fail.
   * An initializer cleanup failure during dependency unload also rejects release until cleanup succeeds.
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
  /**
   * Register a tool binding and initializer statement merged onto `globalThis.cua` inside `cua_run_code`.
   * Program-mode Agent creation waits for the latest runtime. Reload failures are logged and reject
   * creation and release until the next extension change or provider reload succeeds.
   * @param extension - Tool binding and initializer statement active until disposed.
   * @returns A one-shot disposer for this registration. Registrations of the same object share one
   * binding and initializer until the last disposer runs. Adding or removing a binding reloads the runtime.
   */
  registerExtension(extension: CuaProgramExtension): () => void
}

/** Native tool contributions for Agent presets. */
export interface CuaTools {
  /**
   * Install the tool, instructions and optional skill for the lifetime of the preset's provider injection.
   * @param scope - Preset context that injected this service and owns the registrations.
   * @param exposedTool - Requested tool name. A provider configured with `agentPreset: false` always supplies `cua`.
   */
  mount(scope: Context, exposedTool: 'cua' | 'cua_run_code'): void
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Present while a native provider accepts scoped tool registrations. */
    cuaTools: CuaTools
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
): () => void {
  const includeRules = rules !== undefined
  return ctx.skills.registerProvider((): SkillProvider => ({
    name: COMPUTER_USE_SKILL_PROVIDER,
    list: () => {
      const disclosing = isDisclosing()
      if (!disclosing && !includeRules) return Promise.resolve([])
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
      let content = api
      if (rules !== undefined) {
        content = isDisclosing() ? `# CUA API reference and platform rules\n\n${api}\n\n${rules}` : rules
      }
      return Promise.resolve({ ...summary, content })
    },
  }))
}

/**
 * Publish native CUA for preset plugins and supply the default form to Agents without a preset.
 * @param ctx Provider context owning native calls and registrations.
 * @param config Validated provider settings and dedicated runtime bounds.
 * @param tool Native tool shared by raw registrations and the private program registry.
 * @param guidance Raw-tool operation instructions.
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
  const mountCuaSkill = (scope: Context, getContent: () => string): Fiber => {
    return scope.inject(['skills'], (skillCtx) => {
      const computerUseRules = config.offerSkill ? readComputerUseRules() : undefined
      skillCtx.effect(() => registerComputerUseProvider(
        skillCtx,
        computerUseRules,
        getContent,
        () => canDisclose(scope, scopeOf(scope)),
      ), 'cua.skill')
      skillCtx.on('system-prompt/assemble', async (_assembly, context, next) => {
        const nextAssembly = await next()
        const targetScope = context.agent ?? context.scope
        if (!canDisclose(scope, targetScope)) return nextAssembly
        const listed = await skillCtx.skills.list({ scope: targetScope })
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
  const programEnabled = config.agentPreset !== false
  if (programEnabled && config.agentPreset !== 'ptc') {
    ctx.logger.warn('CUA agentPreset no longer selects a preset. Add @deepseek-ai/dsh-tool-cua with exposedTool: cua to the target preset.')
  }
  const instructions = (scope: Context, standalone: boolean) =>
    scope.effect(function* () {
      if (config.progressiveDisclosure) {
        yield mountCuaSkill(scope, standalone ? () => programGuidance : rawText).dispose
      } else if (config.offerSkill) {
        yield scope.inject(['skills'], registerComputerUseSkill).dispose
      }
      yield scope.systemPrompt.section(standalone ? programInstructions(scope) : rawInstructions(scope))
    }, 'cua.instructions')
  const register = (scope: Context, source: ToolDefinition | PtcToolRegistry) =>
    scope.effect(function* () {
      const standalone = source instanceof PtcToolRegistry
      yield instructions(scope, standalone)
      yield standalone ? scope.tools.include(source) : scope.tools.register(source)
    }, 'cua.tool')
  return ctx.inject(['tools', 'agents', 'systemPrompt'], (base) => {
    const defaults = new AgentToolRegistry()
    const defaultName = programEnabled ? 'cua_run_code' : tool.name
    const uncomposed = new Map<Agent, { refresh: () => void; dispose: () => Promise<void> }>()
    const consumers = new Map<Context, ReturnType<typeof register> | undefined>()
    const registrations = new Map<CuaProgramExtension, { count: number }>()
    let program: PtcToolRegistry | undefined
    let activeRuntime: PtcRuntime | undefined
    let failedRemoval: { error: unknown; retry: () => Promise<void> } | undefined
    let reload: (() => void) | undefined
    let stackTransition: Promise<void> = Promise.resolve()
    let closing = false
    // Cordis drains injected consumers before running the provider's own disposers.
    const isClosing = () => closing || !base.fiber.isLive
    const scheduleReload = (): void => { if (!isClosing()) reload?.() }
    let ready: () => Promise<undefined>
    const mountProgram = (scope: Context): void => {
      scope.effect(() => {
        consumers.set(scope, program && register(scope, program))
        return () => {
          const remove = consumers.get(scope)
          consumers.delete(scope)
          return remove?.()
        }
      }, 'cua.program-consumer')
    }
    const attachUncomposed = (agent: Agent): void => {
      // A retired preset still owns its scope. Losing the registry must never enable an omitted tool.
      if (scopeParentOf(agent) !== undefined || uncomposed.has(agent)) return
      let remove: ReturnType<typeof instructions> | undefined
      const dispose = agent.ctx.effect(() => () => {
        uncomposed.delete(agent)
        defaults.set(agent, [])
        return remove?.()
      }, 'cua.uncomposed')
      const refresh = (): void => {
        if (scopeParentOf(agent) !== undefined) {
          void dispose()
          return
        }
        const entry = defaults.get(defaultName)
        if (entry && !defaults.get(defaultName, agent)) defaults.set(agent, [defaultName])
        if (entry && base.tools.getRegistration(defaultName, agent) === entry) {
          remove ??= instructions(agent.ctx, programEnabled)
        } else {
          void remove?.()
          remove = undefined
        }
      }
      uncomposed.set(agent, { refresh, dispose })
      refresh()
    }
    base.effect(function* () {
      yield async () => { await Promise.all([...uncomposed.values()].map(binding => binding.dispose())) }
      if (!programEnabled) {
        yield defaults.register(tool)
        yield base.tools.include(defaults)
      }
      // Re-evaluate the instructions on restrictions and on the first preset binding.
      yield base.on('tools/change', () => {
        for (const binding of uncomposed.values()) binding.refresh()
      }, { prepend: true })
      // Cancel and drain program calls before waiting for preset consumers to release the service.
      yield base.provide('cuaTools', {
        mount(scope, exposedTool) {
          if (programEnabled && exposedTool === 'cua_run_code') {
            mountProgram(scope)
            scope.on('agent/created', ready)
          } else {
            register(scope, tool)
          }
        },
      } satisfies CuaTools)
      if (programEnabled) {
        // Hosts without a model (MCP frontends) and companion plugins share cuaPrograms across runtime reloads.
        base.provide('cuaPrograms', {
          release: async (agent: Agent) => {
            try {
              let pending: Promise<void>
              do {
                pending = stackTransition
                await pending
              } while (pending !== stackTransition)
              if (failedRemoval) throw failedRemoval.error
              await activeRuntime?.release(agent)
            } catch (error) {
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
          registerExtension: (extension: CuaProgramExtension) => {
            let registered = true
            const registration = registrations.get(extension) ?? { count: 0 }
            registration.count++
            if (registration.count === 1) {
              registrations.set(extension, registration)
              scheduleReload()
            }
            return () => {
              if (!registered) return
              registered = false
              registration.count--
              if (registration.count > 0) return
              registrations.delete(extension)
              scheduleReload()
            }
          },
        } satisfies CuaPrograms)
        const mountProgramStack = () => {
          const activeExtensions = [...registrations.keys()]
          const initializerSource = [
            `globalThis.cua = (await import(${programBridgeUrl})).connectCua(() => tools.cua);`,
            ...activeExtensions.map(extension => extension.initializer),
          ].join('\n')
          const runtimeCtx = base.isolate('ptcRuntime')
          const runtime = runtimeCtx.use(NodePtcRuntime, config.standaloneRunCode.runtime)
          let programs: Fiber | undefined
          const initializer = runtimeCtx.use({
            name: 'cua-program-initializer', inject: ['ptcRuntime'],
            apply(owner: Context) {
              // Restoring a runtime dependency can reactivate this plugin before an extension change retries cleanup.
              if (failedRemoval) return
              owner.effect(function* () {
                const removeInitializer = owner.ptcRuntime.registerEnvironmentInitializer(initializerSource)
                activeRuntime = owner.ptcRuntime
                yield async () => {
                  // Concurrent release calls must still reach the runtime while it drains retained processes.
                  try {
                    await removeInitializer()
                  } catch (error) {
                    // Cordis logs disposer errors and resolves Fiber.dispose(). Keep the retryable runtime operation.
                    failedRemoval = { error, retry: removeInitializer }
                    throw error
                  } finally {
                    activeRuntime = undefined
                  }
                }
                const child = owner.use({
                  name: 'cua-program-tools', inject: ['ptcRuntime', 'tools', 'workingDirectory'],
                  apply(consumer: Context) {
                    const registry = new PtcToolRegistry(consumer, {
                      name: 'cua_run_code', description: programDescription, runtime: consumer.ptcRuntime,
                      config: config.standaloneRunCode.executor,
                    })
                    consumer.effect(() => registry.register(tool), 'cua.program-binding')
                    for (const extension of activeExtensions) {
                      consumer.effect(() => registry.register(extension.tool), 'cua.program-extension')
                    }
                    consumer.effect(function* () {
                      yield async () => {
                        program = undefined
                        const pending: Promise<void>[] = []
                        for (const [scope, remove] of consumers) {
                          consumers.set(scope, undefined)
                          pending.push(Promise.resolve(remove?.()))
                        }
                        await Promise.all(pending)
                      }
                      program = registry
                      yield defaults.include(registry)
                      // The unscoped catalog also lists the program, but only an Agent may run it.
                      yield consumer.tools.guard((exec) => {
                        if (exec.name !== 'cua_run_code' || exec.agent !== undefined) return undefined
                        return {
                          reason: 'cua_run_code requires an agent-owned execution.',
                          info: { name: 'ToolContextUnavailableError', code: 'TOOL_CONTEXT_UNAVAILABLE' },
                        }
                      })
                      yield consumer.tools.include(defaults)
                      for (const scope of consumers.keys()) consumers.set(scope, register(scope, registry))
                    }, 'cua.program-publication')
                  },
                })
                programs = child
                yield () => { programs = undefined }
                yield child.dispose
              }, 'cua.environment-initializer')
            },
          })
          return {
            async awaitReady(): Promise<void> {
              // Program tools wait for `workingDirectory`, which may be absent; only failed starts reject readiness.
              for (const fiber of [runtime.isDisposed ? undefined : runtime, initializer]) {
                const settled = await fiber?.settle()
                if (settled?.state === FIBER_FAILED) throw settled.reason
              }
              // The initializer creates `programs` while it activates, so read it only after the initializer settled.
              const settled = await programs?.settle()
              if (settled?.state === FIBER_FAILED) throw settled.reason
              if (failedRemoval) throw failedRemoval.error
            },
            async dispose(): Promise<void> {
              const retry = failedRemoval?.retry
              try { await initializer.dispose() }
              finally { await runtime.dispose() }
              if (retry) {
                await retry()
                failedRemoval = undefined
              }
              if (failedRemoval) throw failedRemoval.error
            },
          }
        }
        let stack = mountProgramStack()
        const rebuild = async () => {
          if (isClosing()) return
          await stack.dispose()
          if (!isClosing()) stack = mountProgramStack()
        }
        reload = () => {
          stackTransition = stackTransition.then(rebuild, rebuild)
          // Registration is synchronous. Keep the rejection visible to release and Agent creation.
          void stackTransition.catch((error: unknown) => {
            base.logger.error('CUA program reload failed. Change the extensions or reload the provider to retry.', error)
          })
        }
        yield async () => {
          try { await stackTransition }
          finally { await stack.dispose() }
        }
        ready = async () => {
          let pending: Promise<void>
          do {
            pending = stackTransition
            try {
              await pending
              if (!isClosing() && pending === stackTransition) await stack.awaitReady()
            } catch (error) {
              if (!isClosing() && pending === stackTransition) throw error
            }
            if (isClosing()) return
          } while (pending !== stackTransition)
          if (program === undefined) {
            throw new Error('CUA program tool is unavailable; restore its private runtime and workingDirectory services, or reload the provider')
          }
        }
      }
      yield base.on('agent/created', async ({ agent }) => {
        if (isClosing() || scopeParentOf(agent) !== undefined) return
        if (programEnabled) await ready()
        if (!isClosing()) attachUncomposed(agent)
      })
      yield () => { closing = true }
      for (const agent of base.agents.list()) attachUncomposed(agent)
    }, 'cua.program-runtime')
  }).dispose
}
