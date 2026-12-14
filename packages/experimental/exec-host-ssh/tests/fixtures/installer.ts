/** Read back the request that a pre-Node command from `runtimeCommand` passes to its static installer. */

/**
 * The installer arguments of a POSIX or Windows pre-Node command, as the destination's installer receives them.
 * @param command - SSH command from `runtimeCommand`.
 * @returns the positional arguments, operation first.
 */
export function installerArguments(command: string): string[] {
  if (command.startsWith('powershell.exe ')) {
    const script = Buffer.from(command.split(' ').at(-1)!, 'base64').toString('utf16le')
    const list = /^\$a = @\((.*)\)$/m.exec(script)?.[1] ?? ''
    return [...list.matchAll(/'((?:[^']|'')*)'/g)].map(([, word]) => word!.replaceAll("''", "'"))
  }
  const marker = "'dsh-node-installer'"
  const tail = command.slice(command.indexOf(marker) + marker.length)
  return [...tail.matchAll(/ ((?:'[^']*'|\\')+)/g)].map(([, word]) => word!.replaceAll("'\\''", "'").slice(1, -1))
}

/** The arguments a test checks, by name; an absent value is empty. */
export interface InstallerRequest {
  readonly operation: string
  readonly url: string
  readonly digest: string
  readonly idleSeconds: string
}

/**
 * Name the arguments of a pre-Node command.
 * @param command - SSH command from `runtimeCommand`.
 * @returns its operation, URL, expected digest and download idle limit.
 */
export function installerRequest(command: string): InstallerRequest {
  const args = installerArguments(command)
  const operation = args[0] ?? ''
  if (operation === 'install') return { operation, url: args[7] ?? '', digest: args[3] ?? '', idleSeconds: args[9] ?? '' }
  if (operation === 'cached') return { operation, url: '', digest: args[2] ?? '', idleSeconds: '' }
  return { operation, url: args[1] ?? '', digest: '', idleSeconds: '' }
}
