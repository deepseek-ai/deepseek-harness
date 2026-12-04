/** Local operating-system information collected independently of authentication and transport. */
import { cpus, platform, release, totalmem } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { querySystem, type QueryResult } from './system-query.ts'
import { readSystemFile } from './system-file.ts'
import type { DeviceInfoMissingReason, SystemCollectOptions, SystemDeviceInfo, SystemInfoField } from './result-types.ts'

type CollectedSystemInfo = { -readonly [K in keyof SystemDeviceInfo]: SystemDeviceInfo[K] }

const VERSION_QUERY = `
$ErrorActionPreference = 'Stop'
$r = Get-Item -LiteralPath 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion'
@{ major = $r.GetValue('CurrentMajorVersionNumber'); minor = $r.GetValue('CurrentMinorVersionNumber'); build = $r.GetValue('CurrentBuildNumber'); revision = $r.GetValue('UBR') } | ConvertTo-Json -Compress
`
const CPU_QUERY = `
$ErrorActionPreference = 'Stop'
ConvertTo-Json -Compress -InputObject @(Get-CimInstance -ClassName Win32_Processor -Property NumberOfCores,Architecture | ForEach-Object { @{ cores = $_.NumberOfCores; architecture = $_.Architecture } })
`
const HARDWARE_QUERY = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Get-CimInstance -ClassName Win32_ComputerSystem -Property Manufacturer,Model | ForEach-Object { @{ manufacturer = $_.Manufacturer; model = $_.Model } } | ConvertTo-Json -Compress
`

const versionComponent = z.number().int().nonnegative().nullable()
const windowsVersion = z.object({
  major: versionComponent, minor: versionComponent, revision: versionComponent,
  build: z.string().regex(/^\d+$/).nullable(),
})
const windowsCpu = z.array(z.object({ cores: z.number().int().positive().nullable(), architecture: z.number().int().nullable() })).min(1)
const windowsHardware = z.object({ manufacturer: z.string().nullable(), model: z.string().nullable() })
const macHardware = z.object({ SPHardwareDataType: z.array(z.object({
  machine_name: z.string().optional(), machine_model: z.string().optional(),
})).length(1) })

/**
 * Read the machine running this process; failed sources leave only their dependent fields missing.
 * @param options - byte/time limits for each command or file read, and cancellation signal.
 * @returns a fresh snapshot with fixed reasons for unavailable fields, without command output.
 * @throws the signal reason on cancellation, after started commands and file reads close.
 * Invalid query bounds throw DEVICE_INFO_INVALID_LIMIT.
 */
export async function collectSystemInfo(options: SystemCollectOptions): Promise<SystemDeviceInfo> {
  options.signal.throwIfAborted()
  if (![options.timeoutMillis, options.maxOutputBytes].every(
    value => Number.isSafeInteger(value) && value >= 1 && value <= 2_147_483_647,
  )) {
    throw new HarnessError('Device information query limits must be integers from 1 to 2147483647.', 'DEVICE_INFO_INVALID_LIMIT')
  }
  const hostPlatform = platform()
  let name: string = hostPlatform
  if (hostPlatform === 'darwin') name = 'macos'
  else if (hostPlatform === 'win32') name = 'windows'
  const collected: CollectedSystemInfo = {
    source: 'system', platform: name, processArchitecture: process.arch, missing: {},
  }
  const processors = optionalValue(cpus) ?? []
  put(collected, 'kernelRelease', optionalValue(release))
  put(collected, 'totalMemoryBytes', optionalValue(totalmem))
  put(collected, 'cpuModel', processors[0]?.model.trim())
  put(collected, 'logicalCpuCount', processors.length)
  if (hostPlatform === 'win32') await readWindows(collected, options)
  else if (hostPlatform === 'darwin') await readMac(collected, options)
  else {
    unavailable(collected, ['osVersion', 'osBuild', 'architecture', 'physicalCpuCount'], 'unsupported')
    if (hostPlatform === 'linux') await readLinuxHardware(collected, options)
    else unavailable(collected, ['manufacturer', 'model', 'modelName'], 'unsupported')
  }
  options.signal.throwIfAborted()
  return collected
}

function optionalValue<T>(read: () => T): T | undefined {
  try { return read() } catch (_sourceRefused) {
    // Other OS sources remain usable when an individual query is refused.
    return undefined
  }
}

function put<K extends SystemInfoField>(collected: CollectedSystemInfo, field: K, value: SystemDeviceInfo[K]): void {
  if (value === undefined || value === '' || (typeof value === 'number' && (!Number.isSafeInteger(value) || value <= 0))) {
    collected.missing[field] = 'unavailable'
  } else {
    collected[field] = value
  }
}

function unavailable(collected: CollectedSystemInfo, fields: readonly SystemInfoField[], reason: DeviceInfoMissingReason): void {
  for (const field of fields) collected.missing[field] = reason
}

async function readWindows(collected: CollectedSystemInfo, options: SystemCollectOptions): Promise<void> {
  const systemRoot = process.env.SystemRoot
  unavailable(collected, ['modelName'], 'unsupported')
  if (!systemRoot) {
    unavailable(collected, ['osVersion', 'osBuild', 'architecture', 'physicalCpuCount', 'manufacturer', 'model'], 'unavailable')
    return
  }
  const executable = join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const query = (script: string): Promise<QueryResult> => querySystem(executable,
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], options)
  const [versionResult, cpuResult, hardwareResult] = await Promise.all([query(VERSION_QUERY), query(CPU_QUERY), query(HARDWARE_QUERY)])
  if (versionResult.kind === 'missing') unavailable(collected, ['osVersion', 'osBuild'], versionResult.reason)
  else readWindowsVersion(collected, versionResult.stdout)
  if (cpuResult.kind === 'missing') unavailable(collected, ['architecture', 'physicalCpuCount'], cpuResult.reason)
  else readWindowsCpu(collected, cpuResult.stdout)
  if (hardwareResult.kind === 'missing') unavailable(collected, ['manufacturer', 'model'], hardwareResult.reason)
  else {
    const hardware = parseJson(hardwareResult.stdout, windowsHardware)
    if (!hardware) unavailable(collected, ['manufacturer', 'model'], 'invalid-value')
    else {
      put(collected, 'manufacturer', hardwareText(hardware.manufacturer))
      put(collected, 'model', hardwareText(hardware.model))
    }
  }
}

function readWindowsVersion(collected: CollectedSystemInfo, stdout: string): void {
  const version = parseJson(stdout, windowsVersion)
  if (!version) {
    unavailable(collected, ['osVersion', 'osBuild'], 'invalid-value')
    return
  }
  put(collected, 'osBuild', version.build ?? undefined)
  const { major, minor, build, revision } = version
  if (major === null || minor === null || build === null || revision === null) collected.missing.osVersion = 'unavailable'
  else collected.osVersion = `${major}.${minor}.${build}.${revision}`
}

function readWindowsCpu(collected: CollectedSystemInfo, stdout: string): void {
  const processors = parseJson(stdout, windowsCpu)
  if (!processors) {
    unavailable(collected, ['architecture', 'physicalCpuCount'], 'invalid-value')
    return
  }
  const counts = processors.map(processor => processor.cores)
  if (counts.every((count): count is number => count !== null)) {
    put(collected, 'physicalCpuCount', counts.reduce((sum, count) => sum + count, 0))
  } else collected.missing.physicalCpuCount = 'unavailable'
  const architectures: Record<number, string> = { 0: 'ia32', 5: 'arm', 9: 'x64', 12: 'arm64' }
  const architecture = processors[0]?.architecture
  const consistent = processors.every(processor => processor.architecture === architecture)
  put(collected, 'architecture', consistent && architecture != null ? architectures[architecture] : undefined)
}

async function readMac(collected: CollectedSystemInfo, options: SystemCollectOptions): Promise<void> {
  unavailable(collected, ['manufacturer'], 'unsupported')
  const [versionResult, cpuResult, hardwareResult] = await Promise.all([
    querySystem('/usr/bin/sw_vers', [], options),
    querySystem('/usr/sbin/sysctl', ['-i', 'hw.physicalcpu', 'hw.optional.arm64', 'hw.model'], options),
    querySystem('/usr/sbin/system_profiler', ['SPHardwareDataType', '-json', '-detailLevel', 'mini'], options),
  ])
  if (versionResult.kind === 'missing') unavailable(collected, ['osVersion', 'osBuild'], versionResult.reason)
  else readMacVersion(collected, versionResult.stdout)
  if (cpuResult.kind === 'missing') unavailable(collected, ['architecture', 'physicalCpuCount', 'model'], cpuResult.reason)
  else readMacCpu(collected, cpuResult.stdout)
  if (hardwareResult.kind === 'missing') unavailable(collected, ['modelName'], hardwareResult.reason)
  else {
    const hardware = parseJson(hardwareResult.stdout, macHardware)
    if (!hardware) collected.missing.modelName = 'invalid-value'
    else {
      const machine = hardware.SPHardwareDataType[0]
      put(collected, 'modelName', hardwareText(machine?.machine_name))
      const model = hardwareText(machine?.machine_model)
      if (collected.model === undefined && model !== undefined) {
        collected.model = model
        delete collected.missing.model
      }
    }
  }
}

function readMacVersion(collected: CollectedSystemInfo, stdout: string): void {
  const fields = parseLines(stdout)
  const product = fields.get('ProductVersion')?.match(/^(\d+(?:\.\d+){1,2})(?: (\([a-z]\)))?$/)
  const extra = fields.get('ProductVersionExtra') || undefined
  const validExtra = extra === undefined || /^\([a-z]\)$/.test(extra)
  const agrees = product?.[2] === undefined || extra === undefined || product[2] === extra
  if (product?.[1] !== undefined && validExtra && agrees) {
    const suffix = product[2] ?? extra
    collected.osVersion = product[1] + (suffix === undefined ? '' : ` ${suffix}`)
  } else collected.missing.osVersion = 'invalid-value'
  const build = fields.get('BuildVersion')
  if (build && /^\d+[A-Za-z]\d+[a-z]?$/.test(build)) collected.osBuild = build
  else collected.missing.osBuild = 'invalid-value'
}

function readMacCpu(collected: CollectedSystemInfo, stdout: string): void {
  const fields = parseLines(stdout)
  put(collected, 'model', hardwareText(fields.get('hw.model')))
  const cores = fields.get('hw.physicalcpu')
  const count = Number(cores)
  if (cores && /^\d+$/.test(cores) && Number.isSafeInteger(count) && count > 0) collected.physicalCpuCount = count
  else collected.missing.physicalCpuCount = 'invalid-value'
  switch (fields.get('hw.optional.arm64')) {
    case '1': collected.architecture = 'arm64'; break
    case '0': collected.architecture = 'x64'; break
    case undefined: collected.missing.architecture = 'unavailable'; break
    default: collected.missing.architecture = 'invalid-value'
  }
}

async function readLinuxHardware(collected: CollectedSystemInfo, options: SystemCollectOptions): Promise<void> {
  unavailable(collected, ['modelName'], 'unsupported')
  const [manufacturer, model] = await Promise.all([
    readSystemFile('/sys/class/dmi/id/sys_vendor', options),
    readSystemFile('/sys/class/dmi/id/product_name', options),
  ])
  const apply = (field: 'manufacturer' | 'model', result: QueryResult): void => {
    if (result.kind === 'missing') collected.missing[field] = result.reason
    else put(collected, field, hardwareText(result.stdout))
  }
  apply('manufacturer', manufacturer)
  apply('model', model)
  if (collected.model !== undefined || options.signal.aborted) return
  const deviceTree = await readSystemFile('/proc/device-tree/model', options)
  if (deviceTree.kind === 'value') {
    const value = hardwareText(deviceTree.stdout.replace(/\0+$/, ''))
    if (value !== undefined) {
      collected.model = value
      delete collected.missing.model
    }
  } else if (collected.missing.model === 'unavailable') collected.missing.model = deviceTree.reason
}

function hardwareText(value: string | null | undefined): string | undefined {
  const text = value?.trim()
  const placeholder = /^(?:default string|system manufacturer|system product name|not specified|not applicable|unknown|none)$/i
  if (!text || placeholder.test(text) || /^to be filled by o\.?e\.?m\.?$/i.test(text)) return undefined
  return text
}

function parseLines(stdout: string): Map<string, string> {
  const entries = new Map<string, string>()
  for (const line of stdout.split(/\r?\n/)) {
    const separator = line.indexOf(':')
    if (separator > 0) entries.set(line.slice(0, separator).trim(), line.slice(separator + 1).trim())
  }
  return entries
}

function parseJson<T>(stdout: string, schema: z.ZodType<T>): T | undefined {
  let json: unknown
  try { json = JSON.parse(stdout) } catch (_invalidJson) {
    // Command output has no usable fields until it passes JSON and field validation.
    return undefined
  }
  return schema.safeParse(json).data
}
