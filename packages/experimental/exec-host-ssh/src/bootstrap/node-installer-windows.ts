/** The static Windows PowerShell body that installs Node on an SSH destination. */

/**
 * Node installer for Windows PowerShell. `$a` holds the installer arguments in the same order as the POSIX installer.
 * The member argument is unused because Windows distributions publish the executable itself.
 */
export const WINDOWS_NODE_INSTALLER = `$ErrorActionPreference = 'Stop'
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
