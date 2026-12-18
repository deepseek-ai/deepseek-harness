/**
 * OpenSSH helpers for the SSH transport: `ssh -G` configuration, known-hosts
 * lookup and scanning, fingerprints, and remote shell commands.
 */

import { readFile, rm } from 'node:fs/promises'
import { finished } from 'node:stream/promises'
import type SubprocessRuntime from '@deepseek-ai/dsh-subprocess'
import { expandHomePath } from '@deepseek-ai/dsh-home-paths'
import { SshExecHostError } from './errors.ts'

/** Effective OpenSSH settings of one destination, from `ssh -G`. */
export interface SshDestination {
  /** Real host name. */
  readonly hostname: string
  /** TCP port. */
  readonly port: string
  /** Name under which known_hosts records the host key. */
  readonly knownHostsName: string
  /** User known-hosts files in OpenSSH order. */
  readonly userKnownHostsFiles: readonly string[]
  /** Global known-hosts files. */
  readonly globalKnownHostsFiles: readonly string[]
}

/** Captured result of one helper command. */
export interface SshCommandResult {
  /** Exit code; null after a signal. */
  readonly exitCode: number | null
  /** Collected standard output. */
  readonly stdout: string
  /** Collected standard error, trimmed. */
  readonly stderr: string
}

/** argv prefix of one OpenSSH tool, such as `['ssh']`. */
export type ToolArgv = readonly [string, ...string[]]

/** Runs one OpenSSH helper command with collected output; `input`, text or bytes, is its complete standard input. */
export type CommandRunner = (
  tool: ToolArgv, args: readonly string[], options: {
    readonly input?: string | Uint8Array
    readonly signal: AbortSignal
    /** Receives each standard error line as it arrives; a line it returns false for is left out of the result. */
    readonly stderrLine?: (line: string) => boolean
  },
) => Promise<SshCommandResult>

/**
 * Build a {@link CommandRunner} over the subprocess provider.
 * @param subprocess - provider that starts the commands.
 * @param cwd - working directory of the commands.
 * @param graceMs - termination grace for cancelled commands.
 * @param maxBytes - collected bytes per output stream; truncated output fails the command.
 * @returns the runner.
 */
export function commandRunner(subprocess: SubprocessRuntime, cwd: string, graceMs: number, maxBytes: number): CommandRunner {
  return async ([program, ...prefix], args, { input, signal, stderrLine }) => {
    let executable: string
    try {
      executable = await subprocess.resolveExecutable(program, undefined, signal)
    } catch (cause) {
      signal.throwIfAborted()
      throw new SshExecHostError('EXEC_HOST_SSH_DEPENDENCY_MISSING', `Required local executable ${program} is unavailable. Install the OpenSSH client or configure its executable path.`, { cause })
    }
    const handle = subprocess.spawn({
      argv: [executable, ...prefix, ...args], cwd, graceMs, signal,
      stdio: {
        stdin: input === undefined ? 'ignore' : 'pipe', stdout: { maxBytes }, stderr: stderrLine === undefined ? { maxBytes } : 'pipe',
      },
    })
    let kept = ''
    let partial = ''
    let reporting = true
    handle.stderr?.setEncoding('utf8').on('data', (text: string) => {
      const received = `${partial}${text}`
      const end = received.lastIndexOf('\n') + 1
      partial = received.slice(end)
      for (const line of received.slice(0, end).split(/\r?\n/).slice(0, -1)) {
        if (reporting && stderrLine?.(line) === true) kept = `${kept}${line}\n`.slice(-maxBytes)
      }
    })
    // The exit status judges the command, so a failed read of its standard error only ends the line reports.
    const drained = handle.stderr === undefined ? undefined : Promise.allSettled([finished(handle.stderr)])
    // The outcome judges a command that exits without reading its input, so a failed write is not reported.
    handle.stdin?.on('error', () => {})
    handle.stdin?.end(input)
    let outcome: Awaited<typeof handle.done>
    try {
      outcome = await handle.done
    } finally {
      if (signal.aborted) {
        reporting = false
        await handle.waitForExit()
      }
    }
    signal.throwIfAborted()
    const read = (stream: 'stdout' | 'stderr'): { text: string; truncated: boolean } => {
      /* v8 ignore next -- collect dispositions always expose their readers. */
      const reader = handle.collected[stream] ?? { readFrom: () => ({ text: '', lossy: false }) }
      const chunk = reader.readFrom(0)
      return { text: chunk.text, truncated: chunk.lossy }
    }
    const stdout = read('stdout')
    if (stdout.truncated) throw new Error(`${program} printed more than ${maxBytes} bytes`)
    await drained
    return { exitCode: outcome.exitCode, stdout: stdout.text, stderr: (handle.stderr === undefined ? read('stderr').text : `${kept}${partial}`).trim() }
  }
}

/**
 * Read a destination's effective settings through `ssh -G`.
 * @param run - command runner.
 * @param ssh - ssh argv prefix.
 * @param host - destination or alias.
 * @param signal - cancellation.
 * @returns the effective settings.
 */
export async function resolveDestination(run: CommandRunner, ssh: ToolArgv, host: string, signal: AbortSignal): Promise<SshDestination> {
  const result = await run(ssh, ['-G', '--', host], { signal })
  if (result.exitCode !== 0) throw new Error(`ssh -G ${host} failed: ${result.stderr}`)
  const settings = new Map<string, string>()
  for (const line of result.stdout.split('\n')) {
    const separator = line.indexOf(' ')
    if (separator > 0 && !settings.has(line.slice(0, separator))) settings.set(line.slice(0, separator), line.slice(separator + 1).trim())
  }
  const hostname = settings.get('hostname') ?? host
  const port = settings.get('port') ?? '22'
  const alias = settings.get('hostkeyalias')
  return {
    hostname, port,
    knownHostsName: alias ?? (port === '22' ? hostname : `[${hostname}]:${port}`),
    userKnownHostsFiles: splitFiles(settings.get('userknownhostsfile')),
    globalKnownHostsFiles: splitFiles(settings.get('globalknownhostsfile')),
  }
}

function splitFiles(value: string | undefined): string[] {
  // Older OpenSSH releases print `~/` paths unexpanded; ssh-keygen -f needs the expanded path.
  return value === undefined ? [] : value.split(/\s+/).filter(file => file !== '' && file !== 'none').map(expandHomePath)
}

/** One fetched host key with its fingerprint. */
export interface ScannedKey {
  /** known_hosts line recorded under the destination's known-hosts name. */
  readonly line: string
  /** `SHA256:` fingerprint, as `ssh-keygen -l` prints it. */
  readonly fingerprint: string
  /** Key type, such as `ED25519`. */
  readonly type: string
}

/**
 * Fetch the host key the destination presents, through ssh itself so the user's proxy and jump-host settings
 * apply, and fingerprint it. ssh records the key in a scratch known-hosts file under `accept-new` and stops before
 * authenticating. Fetching is unauthenticated; a person or a pinned fingerprint must accept a key before it is trusted.
 * @param run - command runner.
 * @param tools - ssh and ssh-keygen argv prefixes and the SSH connection timeout.
 * @param host - destination or alias.
 * @param destination - effective settings.
 * @param scratch - scratch known-hosts file, removed afterwards.
 * @param signal - cancellation.
 * @returns the fetched keys.
 */
export async function fetchHostKeys(
  run: CommandRunner,
  tools: { readonly ssh: ToolArgv; readonly sshKeygen: ToolArgv; readonly connectTimeoutMs: number },
  host: string,
  destination: SshDestination,
  scratch: string,
  signal: AbortSignal,
): Promise<ScannedKey[]> {
  let lines: string[]
  let stderr: string
  try {
    const probe = await run(tools.ssh, [
      '-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=accept-new', '-o', 'HashKnownHosts=no',
      '-o', connectTimeoutOption(tools.connectTimeoutMs),
      '-o', `UserKnownHostsFile=${sshOptionQuote(scratch)}`, '-o', 'GlobalKnownHostsFile=/dev/null',
      '-o', 'ControlPath=none', '-o', 'PreferredAuthentications=none', '--', host, 'true',
    ], { signal })
    stderr = probe.stderr
    lines = (await readFile(scratch, 'utf8').catch(() => '')).split('\n').map(line => line.trim()).filter(line => line !== '' && !line.startsWith('#'))
  } finally {
    await rm(scratch, { force: true })
  }
  if (lines.length === 0) throw new Error(`ssh could not fetch the host key of ${host}: ${stderr}`)
  const keys: ScannedKey[] = []
  for (const fetched of lines) {
    const line = [destination.knownHostsName, ...fetched.split(/\s+/).slice(1)].join(' ')
    const printed = await run(tools.sshKeygen, ['-l', '-f', '-'], { input: `${line}\n`, signal })
    const [, fingerprint, type] = /^\d+ (SHA256:\S+) .* \((\S+)\)$/.exec(printed.stdout.trim()) ?? []
    if (printed.exitCode !== 0 || fingerprint === undefined || type === undefined) {
      throw new Error(`ssh-keygen could not fingerprint a key of ${destination.hostname}: ${printed.stderr}`)
    }
    keys.push({ line, fingerprint, type })
  }
  return keys
}

/**
 * Test whether any known-hosts file records a key for the name.
 * @param run - command runner.
 * @param sshKeygen - ssh-keygen argv prefix.
 * @param name - known-hosts name.
 * @param files - known-hosts files; missing files record nothing.
 * @param signal - cancellation.
 * @returns whether a key is recorded.
 */
export async function isKnownHost(
  run: CommandRunner, sshKeygen: ToolArgv, name: string, files: readonly string[], signal: AbortSignal,
): Promise<boolean> {
  for (const file of files) {
    const result = await run(sshKeygen, ['-F', name, '-f', file], { signal })
    if (result.exitCode === 0 && result.stdout.trim() !== '') return true
  }
  return false
}

/**
 * Quote one word for a POSIX shell.
 * @param word - text to quote.
 * @returns the single-quoted word.
 */
export function shellQuote(word: string): string {
  return `'${word.replaceAll('\'', '\'\\\'\'')}'`
}

/**
 * Express a string literally in Windows PowerShell, including the Unicode quotes its parser recognizes.
 * @param value - text to preserve unchanged.
 * @returns a single-quoted PowerShell expression.
 */
export function powershellLiteral(value: string): string {
  return `'${value.replace(/['‘’‚‛]/gu, '$&$&')}'`
}

/**
 * Invoke Windows PowerShell without passing the script through the OpenSSH login shell's parser.
 * @param script - PowerShell script to execute without profiles or prompts.
 * @returns a command line accepted by the Windows OpenSSH command shell.
 */
export function powershellCommand(script: string): string {
  return `powershell.exe -NoLogo -NoProfile -NonInteractive -EncodedCommand ${Buffer.from(script, 'utf16le').toString('base64')}`
}

/**
 * Start remote Node through Windows PowerShell without passing any SSH bytes through its pipeline.
 * @param node - Node application path or name on the destination.
 * @param inputType - JavaScript module format of the source.
 * @param source - Node code, encoded separately from its eval argument.
 * @returns the OpenSSH command, which exits with the child status or 127 when Node is missing.
 */
export function windowsNodeCommand(node: string, inputType: 'module' | 'commonjs', source: string): string {
  const encoded = Buffer.from(source).toString('base64')
  const evaluate = inputType === 'module'
    ? "await import('data:text/javascript;base64,'+process.argv.splice(1,1)[0])"
    : "eval(Buffer.from(process.argv.splice(1,1)[0],'base64').toString())"
  const argumentsLiteral = powershellLiteral(`--input-type=${inputType} -e "${evaluate}" ${encoded}`)
  const command = powershellCommand(String.raw`
$ErrorActionPreference = 'Stop'
$nodePath = ${powershellLiteral(node)}
if ($nodePath -notmatch '[/\\]') {
  $name = [System.Management.Automation.WildcardPattern]::Escape($nodePath)
  $nodePath = (Get-Command -Name $name -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Path
} else { $nodePath = [IO.Path]::GetFullPath($nodePath) }
if (-not [IO.File]::Exists($nodePath)) { [Console]::Error.WriteLine('DSH_NODE_NOT_FOUND'); exit 127 }
$start = [Diagnostics.ProcessStartInfo]::new()
$start.FileName = $nodePath
$start.Arguments = ${argumentsLiteral}
$start.UseShellExecute = $false
$process = [Diagnostics.Process]::Start($start)
try { $process.WaitForExit(); $status = $process.ExitCode } finally { $process.Dispose() }
exit $status
`)
  // Windows OpenSSH can route this through cmd.exe; leave space for its command prefix.
  if (command.length > 8000) {
    throw new SshExecHostError('EXEC_HOST_SSH_BOOTSTRAP_FAILED', 'Windows SSH cannot launch the daemon with these path lengths. Configure shorter Node and daemon paths.')
  }
  return command
}

/**
 * Quote one path inside an OpenSSH option value.
 * @param path - file path.
 * @returns the double-quoted path.
 */
export function sshOptionQuote(path: string): string {
  if (path.includes('"')) throw new Error(`OpenSSH option paths cannot contain double quotes: ${path}`)
  return `"${path}"`
}

/**
 * Format the provider's connection timeout as OpenSSH's `ConnectTimeout` option.
 * @param connectTimeoutMs - Timeout for one SSH connection; a partial second rounds up.
 * @returns The `ConnectTimeout` option value.
 */
export function connectTimeoutOption(connectTimeoutMs: number): string {
  return `ConnectTimeout=${Math.ceil(connectTimeoutMs / 1000)}`
}

/**
 * Describe how an ssh process ended, for runs that fail with the connection.
 * @param host - destination named in the message.
 * @param done - the process outcome, which rejects when the provider could not run it.
 * @param stderr - reads the retained standard error once the process has ended.
 * @returns the error that ended the channel.
 */
export async function describeEnd(
  host: string, done: Promise<{ readonly exitCode: number | null; readonly signal: string | null }>, stderr: () => string,
): Promise<Error> {
  const detail = (): string => {
    const text = stderr().trim()
    return text === '' ? '' : `: ${text}`
  }
  try {
    const outcome = await done
    return new Error(`ssh to ${host} exited with ${outcome.signal ?? `code ${outcome.exitCode}`}${detail()}`)
  } catch (error) {
    return new Error(`ssh to ${host} failed: ${error instanceof Error ? error.message : String(error)}${detail()}`)
  }
}

/** Daemon location and start-up options on the destination. */
export interface RemoteDaemon {
  readonly node: string
  readonly daemonPath: string
  readonly digest: string
  /** Detected login shell family; Windows launches Node through Windows PowerShell. */
  readonly shell: 'posix' | 'windows'
  /** Absolute path of the destination's ripgrep executable; undefined when it has none. */
  readonly ripgrep: string | undefined
}

/**
 * Build the remote shell command that serves the execution protocol over SSH stdio.
 * @param remote - daemon location and start-up options.
 * @returns the quoted command for ssh.
 */
export function remoteCommand(remote: RemoteDaemon): string {
  const ripgrep = remote.ripgrep === undefined ? [] : ['--ripgrep', remote.ripgrep]
  const args = [remote.daemonPath, 'serve', '--stdio', ...ripgrep]
  const windows = remote.shell === 'windows'
  const argv = windows ? `process.argv.push(...${JSON.stringify(args)});\n` : ''
  // A standalone ESM bundle must also run inside a destination's CommonJS package.
  const launch = `import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
${argv}const source = readFileSync(process.argv[1]);
if (createHash('sha256').update(source).digest('hex') !== ${JSON.stringify(remote.digest)}) {
  throw new Error('Execution daemon changed after bootstrap; retry the connection.');
}
await import('data:text/javascript;base64,' + source.toString('base64'));`
  if (windows) return windowsNodeCommand(remote.node, 'module', launch)
  return `exec ${[remote.node, '--input-type=module', '-e', launch, ...args].map(shellQuote).join(' ')}`
}
