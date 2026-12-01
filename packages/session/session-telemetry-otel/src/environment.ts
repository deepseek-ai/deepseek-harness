/** Host facts stamped on every shipped Session-log record. */
import { arch, cpus, platform, release, totalmem } from 'node:os'

/** Host facts a record carries once. */
export type SessionLogEnvironment = Readonly<Record<string, string | number>>

/** Product-analytics platform names. */
const OS_NAMES: Readonly<Record<string, string>> = { darwin: 'macos', win32: 'windows' }

/**
 * Map a Node platform name to its product-analytics spelling.
 * @param value - the Node platform name.
 * @returns the product-analytics platform name.
 */
export function osName(value: string): string {
  return OS_NAMES[value] ?? value
}

/**
 * Derive the CPU facts from the host's logical processors.
 * @param processors - the host's logical processors.
 * @returns the CPU fields those processors contribute.
 */
export function cpuFields(processors: readonly { model: string }[]): SessionLogEnvironment {
  const model = processors[0]?.model.trim()
  return {
    ...model === undefined || model === '' ? {} : { cpu_model: model },
    cpu_logical_count: processors.length,
  }
}

/**
 * Read the current host's facts. A restricted `node:os` implementation, such as
 * the packed worker runtime's, omits only the facts whose reader is unavailable.
 * @returns the record attributes every Session-log record carries.
 */
export function sessionLogEnvironment(): SessionLogEnvironment {
  const facts: Record<string, string | number> = {}
  const read = (collect: () => void): void => {
    try {
      collect()
    } catch (_error) {
      // A host platform module may implement only part of the node:os surface.
    }
  }
  read(() => {
    const platformName = platform()
    facts.os_name = osName(platformName)
    facts.os_version = `${platformName} ${release()}`
  })
  read(() => {
    facts.os_arch = arch()
    facts.app_arch = arch()
  })
  read(() => { Object.assign(facts, cpuFields(cpus())) })
  read(() => { facts.memory_total_bytes = totalmem() })
  return facts
}
