/** Shell commands for downloading and installing Node on detected SSH destinations. */
import { SshExecHostError } from './errors.ts'
import { powershellCommand, powershellLiteral, shellQuote } from './openssh.ts'
import type { RuntimeTarget } from './runtime-target.ts'

type RuntimeFetch = { readonly url: string; readonly timeoutSeconds: number }

/** One bounded request before a Node runtime is available on the destination. */
export type RuntimeOperation =
  | { readonly kind: 'cached'; readonly key: string; readonly digest?: string }
  | (RuntimeFetch & { readonly kind: 'probeSource' })
  | (RuntimeFetch & { readonly kind: 'manifest' })
  | {
    readonly kind: 'install'
    readonly key: string
    readonly version: string
    readonly digest: string
    readonly maxBytes: number
    /** Exact tar member on POSIX; absent when the payload is the executable. */
    readonly archiveMember?: string
    readonly acquisition: (RuntimeFetch & { readonly kind: 'download'; readonly idleMs: number }) | { readonly kind: 'upload' }
  }

const manifestLimit = 64 * 1024
const curlOptions = '-q --fail --silent --show-error --globoff --location --max-redirs 5 --proto =https --proto-redir =https'
const curlArgs = (quote: (value: string) => string, request: RuntimeFetch) =>
  `${curlOptions} --max-time ${request.timeoutSeconds} --url ${quote(request.url)}`

function curlIdleArgs(idleMs?: number): string {
  if (idleMs === undefined) return ''
  const seconds = Math.max(1, Math.floor(idleMs / 1000))
  return ` --connect-timeout ${seconds} --speed-limit 1 --speed-time ${seconds}`
}

const posixHash = `hash_file() {
  if command -v sha256sum >/dev/null 2>&1; then sum=$(sha256sum < "$1") || return 1
  else sum=$(shasum -a 256 < "$1") || return 1
  fi
  printf '%s' "\${sum%% *}"
}`

const machineExpression = "process.platform + '/' + process.arch"

function posixCommand(target: RuntimeTarget, operation: RuntimeOperation): string {
  const fetch = (request: RuntimeFetch) => `curl ${curlArgs(shellQuote, request)}`
  if (operation.kind === 'probeSource') return `${fetch(operation)} --head --output /dev/null || exit 1`
  const fail = 'set -eu\nfail() { printf \'%s\\n\' "$1" >&2; exit 1; }\numask 077'
  const receive = (limit: number) => `head -c ${limit + 1} > "$asset"`
  const checkSize = (limit: number) => `[ "$(wc -c < "$asset")" -le ${limit} ] || fail 'Node runtime payload is too large'`
  // Old curl versions do not enforce --max-filesize when the response omits Content-Length.
  const download = (request: RuntimeFetch, limit: number, idleMs?: number) => `(
  status=0
  ${fetch(request)}${curlIdleArgs(idleMs)} --max-filesize ${limit} --output - || status=$?
  printf '%s' "$status" > "$work/curl-status"
) | ${receive(limit)}
${checkSize(limit)}
status=$(cat "$work/curl-status")
[ "$status" = 0 ] || fail "Node runtime download failed (curl exit $status)"`
  if (operation.kind === 'manifest') {
    return `${fail}
work=$(mktemp -d "\${TMPDIR:-/tmp}/.stage.XXXXXXXXXX")
trap 'rm -rf "$work"' EXIT
trap 'exit 1' HUP INT TERM
asset="$work/asset"
${download(operation, manifestLimit)}
cat "$asset"`
  }
  const base = `${fail}\ncase "$HOME" in /*) ;; *) fail 'Remote HOME is not absolute' ;; esac
root="$HOME/.cache/dsh/daemon/node"
key=${shellQuote(operation.key)}
exe="$root/$key/node"
receipt="$exe.sha256"
${posixHash}`
  if (operation.kind === 'cached') {
    const expected = operation.digest === undefined ? '' : ` && [ "$hash" = ${shellQuote(operation.digest)} ]`
    return `${base}
if [ ! -L "$root/$key" ] && [ -f "$exe" ] && [ -x "$exe" ] && [ ! -L "$exe" ] && [ -f "$receipt" ] && [ ! -L "$receipt" ] && [ "$(wc -c < "$receipt")" -eq 64 ]; then
  hash=$(hash_file "$exe") || fail 'Cannot verify cached Node runtime'
  if [ "$hash" = "$(cat "$receipt")" ]${expected}; then printf '%s\\n' "$exe"; fi
fi`
  }
  const { acquisition, archiveMember, digest, maxBytes, version } = operation
  const transfer = acquisition.kind === 'download' ? download(acquisition, maxBytes, acquisition.idleMs) : `${receive(maxBytes)}\n${checkSize(maxBytes)}`
  const unpack = archiveMember === undefined ? 'mv "$asset" "$candidate"'
    : `tar -xOzf "$asset" -- ${shellQuote(archiveMember)} > "$candidate" || fail 'Cannot extract Node runtime executable'`
  return `${base}
[ ! -L "$root/$key" ] || fail 'Node runtime directory is a symlink'
mkdir -p "$root/$key"
chmod 700 "$root/$key"
work=$(mktemp -d "$root/$key/.stage.XXXXXXXXXX")
trap 'rm -rf "$work"' EXIT
trap 'exit 1' HUP INT TERM
asset="$work/asset"
${transfer}
[ "$(hash_file "$asset")" = ${shellQuote(digest)} ] || fail 'Node runtime payload SHA-256 mismatch'
candidate="$work/node"
${unpack}
chmod 700 "$candidate"
actual=$("$candidate" --version) && [ "$actual" = ${shellQuote(`v${version}`)} ] || fail 'Node runtime executable did not report the requested version'
actual=$("$candidate" -p ${shellQuote(machineExpression)}) && [ "$actual" = ${shellQuote(`${target.platform}/${target.arch}`)} ] || fail 'Node runtime executable does not match the target platform and architecture'
hash_file "$candidate" > "$work/node.sha256"
[ ! -d "$exe" ] && [ ! -d "$receipt" ] || fail 'Node runtime destination is a directory'
mv -f "$candidate" "$exe"
mv -f "$work/node.sha256" "$receipt"
printf '%s\\n' "$exe"`
}

function windowsCommand(target: RuntimeTarget, operation: RuntimeOperation): string {
  const fetch = (request: RuntimeFetch) => `& curl.exe ${curlArgs(powershellLiteral, request)}`
  if (operation.kind === 'probeSource') return `${fetch(operation)} --head --output NUL\nif ($LASTEXITCODE -ne 0) { exit 1 }`
  const base = '$ErrorActionPreference = \'Stop\'\n[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)'
  const download = (request: RuntimeFetch, limit: number, idleMs?: number) => `$curl = @(& curl.exe -q --version)
  if ($LASTEXITCODE -ne 0 -or $curl[0] -notmatch '^curl ([0-9]+\\.[0-9]+\\.[0-9]+)' -or [version]$Matches[1] -lt [version]'8.4.0') {
    throw 'Bounded Node runtime downloads require curl 8.4.0 or newer'
  }
  ${fetch(request)}${curlIdleArgs(idleMs)} --max-filesize ${limit} --output $asset
  if ($LASTEXITCODE -ne 0) { throw 'Node runtime download failed' }`
  const checkSize = (limit: number) => `if ([IO.FileInfo]::new($asset).Length -gt ${limit}) { throw 'Node runtime payload is too large' }`
  if (operation.kind === 'manifest') {
    return `${base}
$work = [IO.Directory]::CreateDirectory([IO.Path]::Combine([IO.Path]::GetTempPath(), '.stage-' + [Guid]::NewGuid().ToString('N'))).FullName
try {
  $asset = [IO.Path]::Combine($work, 'asset')
  ${download(operation, manifestLimit)}
  ${checkSize(manifestLimit)}
  [Console]::Write([IO.File]::ReadAllText($asset))
} finally { [IO.Directory]::Delete($work, $true) }`
  }
  const files = `${base}
$profileDir = $env:USERPROFILE
if (-not [IO.Path]::IsPathRooted($profileDir)) { throw 'Remote USERPROFILE is not absolute' }
$root = [IO.Path]::Combine([IO.Path]::GetFullPath($profileDir), '.cache', 'dsh\\daemon\\node', ${powershellLiteral(operation.key)})
$exe = [IO.Path]::Combine($root, 'node.exe')
$receipt = $exe + '.sha256'
function IsRegular($p) {
  [IO.File]::Exists($p) -and -not ([IO.File]::GetAttributes($p) -band [IO.FileAttributes]::ReparsePoint)
}
function Hash($p) {
  $h = [Security.Cryptography.SHA256]::Create()
  try {
    $s = [IO.File]::OpenRead($p)
    try { [BitConverter]::ToString($h.ComputeHash($s)).Replace('-', '') } finally { $s.Dispose() }
  } finally { $h.Dispose() }
}`
  if (operation.kind === 'cached') {
    const expected = operation.digest === undefined ? '' : ` -and $hash -eq ${powershellLiteral(operation.digest)}`
    return `${files}
if ((IsRegular $exe) -and (IsRegular $receipt) -and [IO.FileInfo]::new($receipt).Length -eq 64) {
  $hash = Hash $exe
  if ($hash -eq [IO.File]::ReadAllText($receipt)${expected}) { [Console]::WriteLine($exe) }
}`
  }
  const { acquisition, digest, maxBytes, version } = operation
  const transfer = acquisition.kind === 'download' ? download(acquisition, maxBytes, acquisition.idleMs) : `$inputBytes = [Console]::OpenStandardInput()
  $output = [IO.File]::Open($asset, [IO.FileMode]::CreateNew)
  try {
    $buffer = [byte[]]::new(65536)
    while (($count = $inputBytes.Read($buffer, 0, $buffer.Length)) -gt 0) {
      if ($output.Length + $count -gt ${maxBytes}) { throw 'Node runtime payload is too large' }
      $output.Write($buffer, 0, $count)
    }
  } finally { $output.Dispose() }`
  return `${files}
[void][IO.Directory]::CreateDirectory($root)
function Publish($from, $to) {
  try { [IO.File]::Move($from, $to) }
  catch [IO.IOException] {
    if (-not (IsRegular $to)) { throw }
    if ((Hash $from) -ne (Hash $to)) { [IO.File]::Replace($from, $to, ($from + '.previous')) }
  }
}
$work = [IO.Directory]::CreateDirectory([IO.Path]::Combine($root, '.stage-' + [Guid]::NewGuid().ToString('N'))).FullName
try {
  $asset = [IO.Path]::Combine($work, 'asset')
  ${transfer}
  ${checkSize(maxBytes)}
  if ((Hash $asset) -ne ${powershellLiteral(digest)}) { throw 'Node runtime payload SHA-256 mismatch' }
  $candidate = [IO.Path]::Combine($work, 'node.exe')
  [IO.File]::Move($asset, $candidate)
  $actual = & $candidate --version
  if ($LASTEXITCODE -ne 0 -or [string]$actual -cne ${powershellLiteral(`v${version}`)}) { throw 'Node runtime executable did not report the requested version' }
  $actual = & $candidate -p ${powershellLiteral(machineExpression)}
  if ($LASTEXITCODE -ne 0 -or [string]$actual -cne ${powershellLiteral(`${target.platform}/${target.arch}`)}) { throw 'Node runtime executable does not match the target platform and architecture' }
  $stagedReceipt = $candidate + '.sha256'
  [IO.File]::WriteAllText($stagedReceipt, ${powershellLiteral(digest)})
  Publish $candidate $exe
  Publish $stagedReceipt $receipt
  [Console]::WriteLine($exe)
} finally { [IO.Directory]::Delete($work, $true) }`
}

/**
 * Build a pre-Node command for the destination's shell. Cache files live in the trusted SSH user's home.
 * Cache reuse requires the supplied executable digest when available; a receipt alone, as for an archive-backed
 * executable, detects accidental corruption and does not establish trust independently of that home directory.
 * @param target - detected destination platform.
 * @param operation - cache lookup, HTTPS probe, checksum request or checked install.
 * @returns SSH command whose stdout is empty, one absolute executable path, or manifest bytes.
 */
export function runtimeCommand(target: RuntimeTarget, operation: RuntimeOperation): string {
  if (target.platform !== 'win32') return posixCommand(target, operation)
  const command = powershellCommand(windowsCommand(target, operation))
  // Windows OpenSSH can route the command through cmd.exe with an additional command prefix.
  if (command.length > 8000) {
    throw new SshExecHostError('EXEC_HOST_SSH_NODE_BOOTSTRAP_FAILED', 'Windows SSH cannot run this Node bootstrap command. Configure a shorter Node runtime source URL or use a local Node runtime file.')
  }
  return command
}
