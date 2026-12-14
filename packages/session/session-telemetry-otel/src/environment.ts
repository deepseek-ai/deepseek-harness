/** Execution environment facts stamped onto shipped Session-log records. */
import type { ExecutionEnvironmentSnapshot } from '@deepseek-ai/dsh-otel'

/**
 * Map an execution environment snapshot to Session-log attribute names.
 * @param snapshot - available shell and sandbox facts.
 * @returns the present facts under their snake_case attribute names.
 */
export function shellEnvironmentAttributes(snapshot: ExecutionEnvironmentSnapshot): Readonly<Record<string, string>> {
  const facts: Record<string, string> = {}
  if (snapshot.shellImpl !== undefined) facts.shell_impl = snapshot.shellImpl
  if (snapshot.shellVersion !== undefined) facts.shell_version = snapshot.shellVersion
  if (snapshot.sandboxMode !== undefined) facts.sandbox_mode = snapshot.sandboxMode
  if (snapshot.sandboxRunner !== undefined) facts.sandbox_runner = snapshot.sandboxRunner
  if (snapshot.sandboxEnforcement !== undefined) facts.sandbox_enforcement = snapshot.sandboxEnforcement
  return facts
}
