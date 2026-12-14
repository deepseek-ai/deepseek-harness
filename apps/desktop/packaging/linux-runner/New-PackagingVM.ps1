[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Name,
    [Parameter(Mandatory)][string]$Root,
    [Parameter(Mandatory)][string]$BaseVhdx,
    [Parameter(Mandatory)][string]$BaseSha256,
    [Parameter(Mandatory)][string]$SeedIso,
    [Parameter(Mandatory)][string]$UplinkSwitch,
    [Parameter(Mandatory)][string]$ManagementSwitch,
    [Parameter(Mandatory)][string]$UplinkMac,
    [Parameter(Mandatory)][string]$ManagementMac
)
$ErrorActionPreference = 'Stop'
if ($Name -notmatch '^[a-zA-Z0-9][a-zA-Z0-9-]{0,62}$') { throw 'Invalid VM name' }
$folder = Join-Path $Root $Name
if ((Test-Path $folder) -or (Get-VM -Name $Name -ErrorAction SilentlyContinue)) { throw 'Choose a new VM name and directory' }
$base = Get-VHD $BaseVhdx
if ($base.Attached -or $base.ParentPath -or $base.Size -gt 100GB) { throw 'Expected standalone offline base image of at most 100 GiB' }
if ((Get-FileHash -Algorithm SHA256 $BaseVhdx).Hash -ne $BaseSha256) { throw 'Base VHDX checksum mismatch' }
if (!(Test-Path $SeedIso -PathType Leaf)) { throw 'Missing seed ISO' }
if ((Get-VMSwitch -Name $ManagementSwitch).SwitchType -ne 'Internal') { throw 'Expected internal management switch' }
Get-VMSwitch -Name $UplinkSwitch | Out-Null
$uplink = $UplinkMac.Replace(':','')
$management = $ManagementMac.Replace(':','')
if ($uplink -eq $management -or $uplink -notmatch '^[0-9a-fA-F]{12}$' -or $management -notmatch '^[0-9a-fA-F]{12}$') { throw 'Invalid NIC addresses' }
if (Get-VM | Get-VMNetworkAdapter | Where-Object { $_.MacAddress -in @($uplink,$management) }) { throw 'VM NIC address in use' }
New-Item -Type Directory $folder | Out-Null
$disk = Join-Path $folder 'system.vhdx'
Copy-Item $BaseVhdx $disk
Resize-VHD $disk -SizeBytes 100GB
$seed = Join-Path $folder 'cidata.iso'
Copy-Item $SeedIso $seed
New-VM -Name $Name -Path $folder -Generation 2 -MemoryStartupBytes 8GB -VHDPath $disk -SwitchName $UplinkSwitch | Out-Null
Set-VMNetworkAdapter -VMName $Name -StaticMacAddress $uplink
Add-VMNetworkAdapter -VMName $Name -Name management -SwitchName $ManagementSwitch -StaticMacAddress $management
Set-VMProcessor $Name -Count 4
Set-VMMemory $Name -DynamicMemoryEnabled $true -StartupBytes 8GB -MinimumBytes 1GB -MaximumBytes 12GB
Set-VMFirmware $Name -EnableSecureBoot On -SecureBootTemplate MicrosoftUEFICertificateAuthority -FirstBootDevice (Get-VMHardDiskDrive $Name)
Add-VMDvdDrive $Name -Path $seed
Set-VM $Name -AutomaticStartAction Start -AutomaticStopAction ShutDown
Start-VM $Name
