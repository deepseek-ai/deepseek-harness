[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$GuestAddress,
    [Parameter(Mandatory)][string]$IdentityFile,
    [Parameter(Mandatory)][string]$KnownHostsFile,
    [Parameter(Mandatory)][ValidateRange(1024,65535)][int]$GuestPort,
    [Parameter(Mandatory)][ValidateRange(1,65535)][int]$HostPort
)
$ErrorActionPreference = 'Stop'
$remote = [Net.IPAddress]::Parse($GuestAddress)
if ($remote.AddressFamily -ne [Net.Sockets.AddressFamily]::InterNetwork) { throw 'Expected management IPv4 address' }
$identity = (Resolve-Path -LiteralPath $IdentityFile).Path
$knownHosts = (Resolve-Path -LiteralPath $KnownHostsFile).Path
$ssh = (Get-Command ssh.exe -CommandType Application | Select-Object -First 1).Source
while ($true) {
    & $ssh -N -T -i $identity -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=yes -o "UserKnownHostsFile=`"$knownHosts`"" -o ConnectTimeout=10 -o ServerAliveInterval=15 -o ServerAliveCountMax=3 -o ExitOnForwardFailure=yes -R "127.0.0.1:${GuestPort}:127.0.0.1:${HostPort}" "runner@$remote"
    Start-Sleep -Seconds 5
}
