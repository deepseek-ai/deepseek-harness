/** Schemastery fields for platform-specific native CUA configuration. */
import Schema from '@deepseek-ai/schemastery'
import NodePtcRuntime, { type Config as NodeRuntimeConfig } from '@deepseek-ai/dsh-ptc-runtime-node'
import { PtcToolRegistry, type Config as PtcToolRegistryConfig } from '@deepseek-ai/dsh-tool-registry-ptc'

/** Resource bounds for the dedicated CUA program runtime and its nested tool calls. */
export interface CuaStandaloneRunCodeConfig {
  /** Node limits and launch settings; setting executionMode, scriptPersistence, or disableNodeApi is rejected. */
  runtime: Omit<NodeRuntimeConfig, 'executionMode' | 'scriptPersistence' | 'disableNodeApi'>
  /** Timeout-scaled tool-call allowance and maximum concurrent subcalls. */
  executor: PtcToolRegistryConfig
}

const runtimeFields: Record<string, Schema> = {
  ...NodePtcRuntime.Config.dict,
  executionMode: Schema.never().hidden(),
  scriptPersistence: Schema.never().hidden(),
  disableNodeApi: Schema.never().hidden(),
}

/** Validate CUA program limits with the shared Node runtime and PTC registry defaults. */
export const CuaStandaloneRunCodeConfig: Schema<Partial<CuaStandaloneRunCodeConfig>, CuaStandaloneRunCodeConfig> = Schema.object({
  runtime: Schema.object(runtimeFields).default({}),
  executor: PtcToolRegistry.Config.default({}),
})

/** Fixed request-image target for screenshots when no model route selects one. */
export interface CuaScreenshotTargetConfig {
  /** Maximum long edge in pixels; byte-limit enforcement may reduce it further. */
  longEdge: number
  /** Hard encoded-byte limit before Base64 expansion; oversized screenshots are reduced further. */
  maxBytes: number
}

/** Validate an explicit screenshot target; omission resolves the target from the Agent's model route. */
export const CuaScreenshotTargetConfig: Schema<CuaScreenshotTargetConfig> = Schema.object({
  longEdge: Schema.number().step(1).min(1).max(16_384).required(),
  maxBytes: Schema.number().step(1).min(1024).required(),
})

/** Shared configuration fields extended by native platform providers. */
export const CuaConfigFields = {
  simulateUserInputSessionId: Schema.string().pattern(/^\S+$/),
  blockSystemInput: Schema.boolean(),
  requireSystemInputApproval: Schema.boolean().default(true),
  approvalTimeoutMs: Schema.union([
    Schema.number().step(1).min(1).max(2 ** 31 - 1),
    Schema.const(false),
  ]).default(30_000),
  agentPreset: Schema.union([Schema.string().min(1), Schema.const(false)]).default('ptc'),
  offerSkill: Schema.boolean().default(true),
  standaloneRunCode: CuaStandaloneRunCodeConfig.default({}),
  screenshotTarget: Schema.union([CuaScreenshotTargetConfig, Schema.const(undefined)]),
  allowedApps: Schema.array(Schema.object({
    id: Schema.string().pattern(/^[a-f0-9]{64}$/).required(),
    name: Schema.string().required(), executablePath: Schema.string().min(1),
    iconPath: Schema.string().min(1),
  })).default([]),
  helperPath: Schema.string(),
  buildTimeoutMs: Schema.number().step(1).min(1).max(2 ** 31 - 1).default(300_000),
  timeoutMs: Schema.number().step(1).min(1).max(2 ** 31 - 1).default(30_000),
  connectTimeoutMs: Schema.number().step(1).min(1).max(2 ** 31 - 1).default(5000),
  screenshotTimeoutMs: Schema.number().step(1).min(1).max(2 ** 31 - 1).default(5000),
  axTimeoutMs: Schema.number().step(1).min(1).max(2 ** 31 - 1).default(3000),
  maxAppMatches: Schema.number().step(1).min(1).max(1000).default(20),
  maxClipboardBytes: Schema.number().step(1).min(1024).default(32 * 1024 * 1024),
  pasteReadTimeoutMs: Schema.number().step(1).min(1).max(2 ** 31 - 1).default(1000),
  maxRequestBytes: Schema.number().step(1).min(1024).default(1024 * 1024),
  dragDurationMs: Schema.number().step(1).min(1).max(5000).default(400),
  maxClickHoldMs: Schema.number().step(1).min(0).max(2 ** 31 - 1).default(5000),
  dragSteps: Schema.number().step(1).min(1).max(240).default(20),
  maxResponseBytes: Schema.number().step(1).min(1024).default(32 * 1024 * 1024),
  textEventIntervalMs: Schema.number().min(0).max(1000).default(0.25),
  graceMs: Schema.number().step(1).min(1).max(2 ** 31 - 1).default(3000),
  maxElements: Schema.number().step(1).min(1).max(10000).default(2000),
  maxDepth: Schema.number().step(1).min(1).max(100).default(25),
}
