/**
 * Installer commands for downloading and installing Node on detected SSH destinations. Each shell has one static
 * installer body; an operation reaches it only as argument strings, so standard input stays free for executable bytes.
 */
import { deflateRawSync } from 'node:zlib'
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

/**
 * Positional installer arguments; an empty string stands for an absent value. A download's idle limit is in whole
 * seconds because curl's low-speed timer takes seconds.
 */
function installerArguments(target: RuntimeTarget, operation: RuntimeOperation): string[] {
  if (operation.kind === 'probeSource') return ['probe', operation.url, String(operation.timeoutSeconds)]
  if (operation.kind === 'manifest') return ['manifest', operation.url, String(operation.timeoutSeconds), String(manifestLimit)]
  if (operation.kind === 'cached') return ['cached', operation.key, operation.digest ?? '']
  const { acquisition } = operation
  const download = acquisition.kind === 'download'
    ? [acquisition.url, String(acquisition.timeoutSeconds), String(Math.max(1, Math.floor(acquisition.idleMs / 1000)))]
    : ['', '', '']
  return [
    'install', operation.key, operation.version, operation.digest, String(operation.maxBytes), operation.archiveMember ?? '',
    `${target.platform}/${target.arch}`, ...download,
  ]
}

/**
 * POSIX installer. Arguments:
 * `probe <url> <seconds>`, `manifest <url> <seconds> <limit>`, `cached <key> <digest>`, and
 * `install <key> <version> <digest> <limit> <member> <platform/arch> <url> <seconds> <idle>`, where an empty URL reads the
 * payload from standard input.
 */
const posixInstaller = `set -eu
umask 077
fail() { printf '%s\\n' "$1" >&2; exit 1; }
fetch() {
  fetch_url=$1; fetch_seconds=$2; shift 2
  curl -q --fail --silent --show-error --globoff --location --max-redirs 5 --proto =https --proto-redir =https --max-time "$fetch_seconds" "$@" --url "$fetch_url"
}
receive() {
  head -c "$(($1 + 1))" > "$asset"
  [ "$(wc -c < "$asset")" -le "$1" ] || fail 'Node runtime payload is too large'
}
download() {
  download_url=$1; download_seconds=$2; download_limit=$3; download_idle=$4
  set -- --max-filesize "$download_limit" --output -
  [ -z "$download_idle" ] || set -- --connect-timeout "$download_idle" --speed-limit 1 --speed-time "$download_idle" "$@"
  # Old curl versions do not enforce --max-filesize when the response omits Content-Length.
  (
    status=0
    fetch "$download_url" "$download_seconds" "$@" || status=$?
    printf '%s' "$status" > "$work/curl-status"
  ) | receive "$download_limit"
  status=$(cat "$work/curl-status")
  [ "$status" = 0 ] || fail "Node runtime download failed (curl exit $status)"
}
hash_file() {
  if command -v sha256sum >/dev/null 2>&1; then sum=$(sha256sum < "$1") || return 1
  else sum=$(shasum -a 256 < "$1") || return 1
  fi
  printf '%s' "\${sum%% *}"
}
stage() {
  work=$(mktemp -d "$1/.stage.XXXXXXXXXX")
  trap 'rm -rf "$work"' EXIT
  trap 'exit 1' HUP INT TERM
  asset="$work/asset"
}
operation=$1
shift
case "$operation" in
  probe) fetch "$1" "$2" --head --output /dev/null || exit 1; exit 0 ;;
  manifest) stage "\${TMPDIR:-/tmp}"; download "$1" "$2" "$3" ''; cat "$asset"; exit 0 ;;
  cached|install) ;;
  *) fail "Unknown Node runtime operation $operation" ;;
esac
case "$HOME" in /*) ;; *) fail 'Remote HOME is not absolute' ;; esac
root="$HOME/.cache/dsh/daemon/node"
key=$1
exe="$root/$key/node"
receipt="$exe.sha256"
if [ "$operation" = cached ]; then
  if [ ! -L "$root/$key" ] && [ -f "$exe" ] && [ -x "$exe" ] && [ ! -L "$exe" ] && [ -f "$receipt" ] && [ ! -L "$receipt" ] && [ "$(wc -c < "$receipt")" -eq 64 ]; then
    hash=$(hash_file "$exe") || fail 'Cannot verify cached Node runtime'
    if [ "$hash" = "$(cat "$receipt")" ] && { [ -z "$2" ] || [ "$hash" = "$2" ]; }; then printf '%s\\n' "$exe"; fi
  fi
  exit 0
fi
version=$2; digest=$3; limit=$4; member=$5; machine=$6; url=$7; seconds=$8; idle=$9
[ ! -L "$root/$key" ] || fail 'Node runtime directory is a symlink'
mkdir -p "$root/$key"
chmod 700 "$root/$key"
stage "$root/$key"
if [ -n "$url" ]; then download "$url" "$seconds" "$limit" "$idle"; else receive "$limit"; fi
[ "$(hash_file "$asset")" = "$digest" ] || fail 'Node runtime payload SHA-256 mismatch'
candidate="$work/node"
if [ -n "$member" ]; then
  tar -xOzf "$asset" -- "$member" > "$candidate" || fail 'Cannot extract Node runtime executable'
else
  mv "$asset" "$candidate"
fi
chmod 700 "$candidate"
actual=$("$candidate" --version) && [ "$actual" = "v$version" ] || fail 'Node runtime executable did not report the requested version'
actual=$("$candidate" -p "process.platform + '/' + process.arch") && [ "$actual" = "$machine" ] || fail 'Node runtime executable does not match the target platform and architecture'
hash_file "$candidate" > "$work/node.sha256"
[ ! -d "$exe" ] && [ ! -d "$receipt" ] || fail 'Node runtime destination is a directory'
mv -f "$candidate" "$exe"
mv -f "$work/node.sha256" "$receipt"
printf '%s\\n' "$exe"
`

/**
 * Windows PowerShell installer. `$a` holds the installer arguments in the POSIX installer's order. The member argument
 * is unused because Windows distributions publish the executable itself.
 */
const powershellInstaller = `$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
function Fetch($url, $seconds, $more) {
  & curl.exe -q --fail --silent --show-error --globoff --location --max-redirs 5 --proto =https --proto-redir =https --max-time $seconds @more --url $url
}
if ($a[0] -eq 'probe') {
  Fetch $a[1] $a[2] @('--head', '--output', 'NUL')
  if ($LASTEXITCODE -ne 0) { exit 1 }
  exit 0
}
function Download($url, $seconds, $limit, $idle) {
  $curl = @(& curl.exe -q --version)
  if ($LASTEXITCODE -ne 0 -or $curl[0] -notmatch '^curl ([0-9]+\\.[0-9]+\\.[0-9]+)' -or [version]$Matches[1] -lt [version]'8.4.0') {
    throw 'Bounded Node runtime downloads require curl 8.4.0 or newer'
  }
  $more = @('--max-filesize', $limit, '--output', $asset)
  if ($idle) { $more = @('--connect-timeout', $idle, '--speed-limit', '1', '--speed-time', $idle) + $more }
  Fetch $url $seconds $more
  if ($LASTEXITCODE -ne 0) { throw 'Node runtime download failed' }
  if ([IO.FileInfo]::new($asset).Length -gt [long]$limit) { throw 'Node runtime payload is too large' }
}
function Stage($parent) { [IO.Directory]::CreateDirectory([IO.Path]::Combine($parent, '.stage-' + [Guid]::NewGuid().ToString('N'))).FullName }
if ($a[0] -eq 'manifest') {
  $work = Stage ([IO.Path]::GetTempPath())
  try {
    $asset = [IO.Path]::Combine($work, 'asset')
    Download $a[1] $a[2] $a[3] ''
    [Console]::Write([IO.File]::ReadAllText($asset))
  } finally { [IO.Directory]::Delete($work, $true) }
  exit 0
}
if ($a[0] -ne 'cached' -and $a[0] -ne 'install') { throw ('Unknown Node runtime operation ' + $a[0]) }
$profileDir = $env:USERPROFILE
if (-not [IO.Path]::IsPathRooted($profileDir)) { throw 'Remote USERPROFILE is not absolute' }
$root = [IO.Path]::Combine([IO.Path]::GetFullPath($profileDir), '.cache', 'dsh\\daemon\\node', $a[1])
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
}
if ($a[0] -eq 'cached') {
  if ((IsRegular $exe) -and (IsRegular $receipt) -and [IO.FileInfo]::new($receipt).Length -eq 64) {
    $hash = Hash $exe
    if ($hash -eq [IO.File]::ReadAllText($receipt) -and (-not $a[2] -or $hash -eq $a[2])) { [Console]::WriteLine($exe) }
  }
  exit 0
}
$digest = $a[3]
$limit = [long]$a[4]
[void][IO.Directory]::CreateDirectory($root)
function Publish($from, $to) {
  try { [IO.File]::Move($from, $to) }
  catch [IO.IOException] {
    if (-not (IsRegular $to)) { throw }
    if ((Hash $from) -ne (Hash $to)) { [IO.File]::Replace($from, $to, ($from + '.previous')) }
  }
}
$work = Stage $root
try {
  $asset = [IO.Path]::Combine($work, 'asset')
  if ($a[7]) { Download $a[7] $a[8] $limit $a[9] }
  else {
    $inputBytes = [Console]::OpenStandardInput()
    $output = [IO.File]::Open($asset, [IO.FileMode]::CreateNew)
    try {
      $buffer = [byte[]]::new(65536)
      while (($count = $inputBytes.Read($buffer, 0, $buffer.Length)) -gt 0) {
        if ($output.Length + $count -gt $limit) { throw 'Node runtime payload is too large' }
        $output.Write($buffer, 0, $count)
      }
    } finally { $output.Dispose() }
  }
  if ((Hash $asset) -ne $digest) { throw 'Node runtime payload SHA-256 mismatch' }
  $candidate = [IO.Path]::Combine($work, 'node.exe')
  [IO.File]::Move($asset, $candidate)
  $actual = & $candidate --version
  if ($LASTEXITCODE -ne 0 -or [string]$actual -cne ('v' + $a[2])) { throw 'Node runtime executable did not report the requested version' }
  $actual = & $candidate -p "process.platform + '/' + process.arch"
  if ($LASTEXITCODE -ne 0 -or [string]$actual -cne $a[6]) { throw 'Node runtime executable does not match the target platform and architecture' }
  $stagedReceipt = $candidate + '.sha256'
  [IO.File]::WriteAllText($stagedReceipt, $digest)
  Publish $candidate $exe
  Publish $stagedReceipt $receipt
  [Console]::WriteLine($exe)
} finally { [IO.Directory]::Delete($work, $true) }
`

/**
 * Build a pre-Node command for the destination's shell. Cache files live in the trusted SSH user's home.
 * Cache reuse requires the supplied executable digest when available; a receipt alone, as for an archive-backed
 * executable, detects accidental corruption and does not establish trust independently of that home directory.
 * @param target - detected destination platform.
 * @param operation - cache lookup, HTTPS probe, checksum request or checked install.
 * @returns SSH command whose stdout is empty, one absolute executable path, or manifest bytes.
 * @throws SshExecHostError when the Windows command exceeds the length that cmd.exe accepts.
 */
export function runtimeCommand(target: RuntimeTarget, operation: RuntimeOperation): string {
  const args = installerArguments(target, operation)
  if (target.platform !== 'win32') return ['sh', '-c', posixInstaller, 'dsh-node-installer', ...args].map(shellQuote).join(' ')
  // The command carries the installer deflated: in plain text it exceeds the cmd.exe line once encoded for -EncodedCommand.
  // Deflating per command keeps module evaluation free of zlib, which browser-worker deployments of this module lack.
  const installer = deflateRawSync(powershellInstaller, { level: 9 }).toString('base64')
  const command = powershellCommand(`$a = @(${args.map(powershellLiteral).join(', ')})
$z = [IO.Compression.DeflateStream]::new([IO.MemoryStream]::new([Convert]::FromBase64String('${installer}')), [IO.Compression.CompressionMode]::Decompress)
. ([ScriptBlock]::Create([IO.StreamReader]::new($z).ReadToEnd()))`)
  // Windows OpenSSH can route the command through cmd.exe, whose command line holds at most 8191 characters, with an
  // additional command prefix.
  if (command.length > 8000) {
    throw new SshExecHostError('EXEC_HOST_SSH_NODE_BOOTSTRAP_FAILED', 'Windows SSH cannot run this Node bootstrap command. Configure a shorter Node runtime source URL or use a local Node runtime file.')
  }
  return command
}
