/** Shared execution-environment reporting snapshot vocabulary. @module */
import type { SandboxEnforcement, SandboxMode, SandboxRunner } from '@deepseek-ai/dsh-sandbox'

/** Shell implementation identity recognized from the executable and its version output. */
export type ShellImplementation =
  | 'gnu-bash'
  | 'zsh'
  | 'dash'
  | 'busybox-ash'
  | 'fish'
  | 'mksh'
  | 'pwsh-5'
  | 'pwsh-6'
  | 'pwsh-7'
  | 'other'

/** Shell and sandbox facts for one reporting snapshot; absent facts stay omitted. */
export interface ExecutionEnvironmentSnapshot {
  /** Shell implementation behind the executor executable when the probe or its name identifies it. */
  readonly shellImpl?: ShellImplementation
  /** Version reported by that shell executable. */
  readonly shellVersion?: string
  /** Session-resolved sandbox mode for shell execution. */
  readonly sandboxMode?: SandboxMode
  /** Selected confinement runner for a confined sandbox mode. */
  readonly sandboxRunner?: SandboxRunner
  /** Enforcement completeness of the selected runner. */
  readonly sandboxEnforcement?: SandboxEnforcement
}
