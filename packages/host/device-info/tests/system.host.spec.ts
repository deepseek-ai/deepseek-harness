import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as os from 'node:os'
import { querySystem } from '../src/system-query.ts'
import { readSystemFile } from '../src/system-file.ts'
import { collectSystemInfo } from '../src/system.ts'

vi.mock('node:os', async importOriginal => ({ ...await importOriginal<typeof os>(),
  platform: vi.fn(), cpus: vi.fn(), totalmem: vi.fn(), release: vi.fn(), machine: vi.fn(),
}))
vi.mock('../src/system-query.ts', () => ({ querySystem: vi.fn() }))
vi.mock('../src/system-file.ts', () => ({ readSystemFile: vi.fn() }))

const options = () => ({ timeoutMillis: 5000, maxOutputBytes: 16384, signal: new AbortController().signal })
const windows = { major: 10, minor: 0, build: '26300', revision: 9457 }
const processors = [{ cores: 8, architecture: 9 }, { cores: 6, architecture: 9 }]
const macVersion = 'ProductName: macOS\nProductVersion: 27.0.1\nBuildVersion: 26A434\n'
const hardware = { manufacturer: 'Fixture Manufacturer', model: 'Fixture Model' }
const macHardware = { SPHardwareDataType: [{ machine_name: 'MacBook Pro', serial_number: 'excluded serial', platform_UUID: 'excluded UUID' }] }
const macCpu = 'hw.physicalcpu: 8\nhw.optional.arm64: 1\nhw.model: Mac16,1\n'

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(querySystem).mockResolvedValue({ kind: 'value', stdout: JSON.stringify(macHardware) })
  vi.mocked(readSystemFile).mockResolvedValue({ kind: 'missing', reason: 'unavailable' })
  vi.stubEnv('SystemRoot', 'C:\\Windows')
  vi.mocked(os.platform).mockReturnValue('win32')
  vi.mocked(os.release).mockReturnValue('10.0.26300')
  vi.mocked(os.machine).mockReturnValue('x86_64')
  vi.mocked(os.totalmem).mockReturnValue(32 * 1024 ** 3)
  vi.mocked(os.cpus).mockReturnValue(Array.from({ length: 20 }, () => ({
    model: 'Fixture CPU', speed: 2400, times: { user: 0, nice: 0, sys: 0, idle: 0, irq: 0 },
  })))
})
afterEach(() => { vi.unstubAllEnvs() })

function outputs(version: unknown = windows, cpu: unknown = processors, machine: unknown = hardware): void {
  vi.mocked(querySystem).mockResolvedValueOnce({ kind: 'value', stdout: JSON.stringify(version) })
    .mockResolvedValueOnce({ kind: 'value', stdout: JSON.stringify(cpu) })
    .mockResolvedValueOnce({ kind: 'value', stdout: JSON.stringify(machine) })
}
it('preserves Windows revision and sums physical cores across sockets independently of logical count', async () => {
  outputs()
  expect(await collectSystemInfo(options())).toEqual({
    source: 'system', platform: 'windows', kernelRelease: '10.0.26300', osVersion: '10.0.26300.9457', osBuild: '26300',
    architecture: 'x64', processArchitecture: process.arch, cpuModel: 'Fixture CPU', logicalCpuCount: 20,
    physicalCpuCount: 14, totalMemoryBytes: 34359738368, ...hardware, missing: { modelName: 'unsupported' },
  })
  for (const [command, args] of vi.mocked(querySystem).mock.calls) {
    expect(command).toContain('powershell.exe')
    expect(args.slice(0, 3)).toEqual(['-NoProfile', '-NonInteractive', '-EncodedCommand'])
    const script = Buffer.from(args[3]!, 'base64').toString('utf16le')
    expect(script).not.toMatch(/UUID|SerialNumber|ProductId|Hostname|Win32_ComputerSystemProduct/i)
  }
})
it.each([0, 9457, 9458])('retains a genuine Windows revision of %s', async (revision) => {
  outputs({ ...windows, revision })
  expect((await collectSystemInfo(options())).osVersion).toBe(`10.0.26300.${revision}`)
})
it('does not invent revision zero when UBR is missing', async () => {
  outputs({ ...windows, revision: null })
  const result = await collectSystemInfo(options())
  expect(result.osBuild).toBe('26300')
  expect(result).not.toHaveProperty('osVersion')
  expect(result.missing).toEqual({ osVersion: 'unavailable', modelName: 'unsupported' })
})
it('marks missing build, major, and minor without discarding CPU metadata', async () => {
  outputs({ major: null, minor: null, build: null, revision: null })
  const result = await collectSystemInfo(options())
  expect(result.missing).toEqual({ osVersion: 'unavailable', osBuild: 'unavailable', modelName: 'unsupported' })
  expect(result.physicalCpuCount).toBe(14)
})
it.each([
  { major: -1, minor: 0, build: '26300', revision: 9457 },
  { ...windows, revision: '9457' }, { ...windows, build: '26300.9457' },
])('rejects invalid Windows version JSON: %j', async (version) => {
  outputs(version)
  expect((await collectSystemInfo(options())).missing).toMatchObject({ osVersion: 'invalid-value', osBuild: 'invalid-value' })
})
it.each([{ cpu: [] }, { cpu: [{ cores: 0, architecture: 9 }] }, { cpu: [{ cores: '8', architecture: 9 }] }])('rejects invalid CPU fields: %j', async ({ cpu }) => {
  outputs(windows, cpu)
  expect((await collectSystemInfo(options())).missing).toEqual({ architecture: 'invalid-value', physicalCpuCount: 'invalid-value', modelName: 'unsupported' })
})
it.each([null, 99])('marks unavailable CPU architecture %s and physical cores', async (architecture) => {
  outputs(windows, [{ cores: null, architecture }])
  const result = await collectSystemInfo(options())
  expect(result.missing).toEqual({ architecture: 'unavailable', physicalCpuCount: 'unavailable', modelName: 'unsupported' })
  expect(result).not.toHaveProperty('physicalCpuCount')
})
it('does not merge conflicting socket architectures', async () => {
  outputs(windows, [{ cores: 4, architecture: 9 }, { cores: 4, architecture: 12 }])
  expect((await collectSystemInfo(options())).missing.architecture).toBe('unavailable')
})
it('reads native Windows ARM64 independently of the application binary', async () => {
  outputs(windows, [{ cores: 8, architecture: 12 }])
  const result = await collectSystemInfo(options())
  expect(result.architecture).toBe('arm64')
  expect(result.processArchitecture).toBe(process.arch)
})
it.each([undefined, ''])('omits Windows query fields when SystemRoot is %s', async (root) => {
  vi.stubEnv('SystemRoot', root)
  const result = await collectSystemInfo(options())
  expect(querySystem).not.toHaveBeenCalled()
  expect(result.missing).toEqual({ osVersion: 'unavailable', osBuild: 'unavailable', architecture: 'unavailable', physicalCpuCount: 'unavailable', manufacturer: 'unavailable', model: 'unavailable', modelName: 'unsupported' })
})
it.each(['timeout', 'output-limit', 'query-failed'] as const)('isolates %s from local CPU and memory fields', async (reason) => {
  vi.mocked(querySystem).mockResolvedValue({ kind: 'missing', reason })
  const result = await collectSystemInfo(options())
  expect(result.cpuModel).toBe('Fixture CPU')
  expect(result.totalMemoryBytes).toBe(34359738368)
  expect(result.missing).toEqual({ osVersion: reason, osBuild: reason, architecture: reason, physicalCpuCount: reason, manufacturer: reason, model: reason, modelName: 'unsupported' })
})
it('rejects malformed JSON without exposing raw output', async () => {
  vi.mocked(querySystem).mockResolvedValue({ kind: 'value', stdout: 'private output' })
  const result = await collectSystemInfo(options())
  expect(result.missing.osVersion).toBe('invalid-value')
  expect(JSON.stringify(result)).not.toContain('private')
})
it.each(['1', '0'])('reports macOS product version and native architecture when arm64=%s', async (arm) => {
  vi.mocked(os.platform).mockReturnValue('darwin')
  vi.mocked(os.release).mockReturnValue('26.0.0')
  vi.mocked(querySystem).mockResolvedValueOnce({ kind: 'value', stdout: macVersion })
    .mockResolvedValueOnce({ kind: 'value', stdout: macCpu.replace('arm64: 1', `arm64: ${arm}`) })
  const result = await collectSystemInfo(options())
  expect(result).toMatchObject({ platform: 'macos', kernelRelease: '26.0.0', osVersion: '27.0.1', osBuild: '26A434',
    architecture: arm === '1' ? 'arm64' : 'x64', processArchitecture: process.arch, physicalCpuCount: 8,
    model: 'Mac16,1', modelName: 'MacBook Pro', missing: { manufacturer: 'unsupported' } })
  expect(vi.mocked(querySystem).mock.calls.map(([command, args]) => [command, args])).toEqual([
    ['/usr/bin/sw_vers', []], ['/usr/sbin/sysctl', ['-i', 'hw.physicalcpu', 'hw.optional.arm64', 'hw.model']],
    ['/usr/sbin/system_profiler', ['SPHardwareDataType', '-json', '-detailLevel', 'mini']],
  ])
})
it('leaves macOS architecture unavailable when the kernel omits its architecture field', async () => {
  vi.mocked(os.platform).mockReturnValue('darwin')
  vi.mocked(querySystem).mockResolvedValueOnce({ kind: 'value', stdout: macVersion })
    .mockResolvedValueOnce({ kind: 'value', stdout: 'hw.physicalcpu: 8\n' })
  const result = await collectSystemInfo(options())
  expect(result).not.toHaveProperty('architecture')
  expect(result.missing).toEqual({ architecture: 'unavailable', model: 'unavailable', manufacturer: 'unsupported' })
  expect(result.physicalCpuCount).toBe(8)
  expect(result.osVersion).toBe('27.0.1')
})
it('preserves macOS security response suffixes', async () => {
  vi.mocked(os.platform).mockReturnValue('darwin')
  vi.mocked(querySystem).mockResolvedValueOnce({ kind: 'value', stdout: `${macVersion}ProductVersionExtra: (a)\n` })
    .mockResolvedValueOnce({ kind: 'value', stdout: macCpu })
  expect((await collectSystemInfo(options())).osVersion).toBe('27.0.1 (a)')
})
it.each(['', 'ProductVersion: garbage\nBuildVersion: private\nProductVersionExtra: invalid',
  'ProductVersion: 27.0.1\nBuildVersion: bad\nProductVersionExtra: invalid'])('rejects invalid macOS metadata: %s', async (stdout) => {
  vi.mocked(os.platform).mockReturnValue('darwin')
  vi.mocked(querySystem).mockResolvedValueOnce({ kind: 'value', stdout })
    .mockResolvedValueOnce({ kind: 'value', stdout: 'hw.physicalcpu: 0\nhw.optional.arm64: unknown' })
  expect((await collectSystemInfo(options())).missing).toEqual({
    osVersion: 'invalid-value', osBuild: 'invalid-value', physicalCpuCount: 'invalid-value', architecture: 'invalid-value',
    model: 'unavailable', manufacturer: 'unsupported',
  })
})
it('reports macOS query failure independently of Node fields', async () => {
  vi.mocked(os.platform).mockReturnValue('darwin')
  vi.mocked(querySystem).mockResolvedValue({ kind: 'missing', reason: 'timeout' })
  expect((await collectSystemInfo(options())).missing).toEqual({ osVersion: 'timeout', osBuild: 'timeout', architecture: 'timeout', physicalCpuCount: 'timeout', model: 'timeout', modelName: 'timeout', manufacturer: 'unsupported' })
})
it.each([0, Number.NaN, 1.5])('marks unavailable memory %s instead of reporting zero', async (memory) => {
  vi.mocked(os.totalmem).mockReturnValue(memory)
  vi.mocked(os.cpus).mockReturnValue([])
  outputs()
  const result = await collectSystemInfo(options())
  expect(result).not.toHaveProperty('totalMemoryBytes')
  expect(result.missing).toMatchObject({ totalMemoryBytes: 'unavailable', cpuModel: 'unavailable', logicalCpuCount: 'unavailable' })
})
it('isolates refused synchronous OS sources', async () => {
  for (const source of [os.totalmem, os.cpus, os.release]) vi.mocked(source).mockImplementation(() => { throw new Error('source refused') })
  outputs()
  expect((await collectSystemInfo(options())).missing).toMatchObject({ kernelRelease: 'unavailable', totalMemoryBytes: 'unavailable', cpuModel: 'unavailable', logicalCpuCount: 'unavailable' })
})
it('marks unsupported platform queries without spawning commands', async () => {
  vi.mocked(os.platform).mockReturnValue('freebsd')
  expect((await collectSystemInfo(options())).missing).toEqual({ osVersion: 'unsupported', osBuild: 'unsupported', architecture: 'unsupported', physicalCpuCount: 'unsupported', manufacturer: 'unsupported', model: 'unsupported', modelName: 'unsupported' })
  expect(querySystem).not.toHaveBeenCalled()
})

it.each(['', 'ProductVersionExtra: (a)\n', 'ProductVersionExtra:\n'])('accepts an inline macOS response suffix without doubling it: %s', async (extra) => {
  vi.mocked(os.platform).mockReturnValue('darwin')
  vi.mocked(querySystem).mockResolvedValueOnce({ kind: 'value', stdout: macVersion.replace('27.0.1', '13.4.1 (a)') + extra })
    .mockResolvedValueOnce({ kind: 'value', stdout: macCpu })
  expect((await collectSystemInfo(options())).osVersion).toBe('13.4.1 (a)')
})
it('rejects conflicting macOS response suffixes', async () => {
  vi.mocked(os.platform).mockReturnValue('darwin')
  vi.mocked(querySystem).mockResolvedValueOnce({ kind: 'value', stdout: macVersion.replace('27.0.1', '13.4.1 (a)') + 'ProductVersionExtra: (b)\n' })
    .mockResolvedValueOnce({ kind: 'value', stdout: macCpu })
  expect((await collectSystemInfo(options())).missing.osVersion).toBe('invalid-value')
})

it('prioritizes cancellation before checking limits or reading OS data', async () => {
  const owner = new AbortController()
  const reason = new Error('collection stopped')
  owner.abort(reason)
  await expect(collectSystemInfo({ ...options(), timeoutMillis: 0, signal: owner.signal })).rejects.toBe(reason)
  expect(os.platform).not.toHaveBeenCalled()
  expect(querySystem).not.toHaveBeenCalled()
})

it('waits for both started queries before rejecting a cancelled collection', async () => {
  const version = Promise.withResolvers<Awaited<ReturnType<typeof querySystem>>>()
  const cpu = Promise.withResolvers<Awaited<ReturnType<typeof querySystem>>>()
  vi.mocked(querySystem).mockReturnValueOnce(version.promise).mockReturnValueOnce(cpu.promise)
  const owner = new AbortController()
  const reason = new Error('collection stopped')
  const collected = collectSystemInfo({ ...options(), signal: owner.signal })
  const rejected = expect(collected).rejects.toBe(reason)
  let settled = false
  void collected.then(() => { settled = true }, () => { settled = true })
  owner.abort(reason)
  version.resolve({ kind: 'missing', reason: 'query-failed' })
  await Promise.resolve()
  expect(settled).toBe(false)
  cpu.resolve({ kind: 'missing', reason: 'query-failed' })
  await rejected
})

it.each([
  { timeoutMillis: 0 }, { maxOutputBytes: 0 }, { timeoutMillis: -1 }, { maxOutputBytes: 1.5 },
  { timeoutMillis: Number.NaN }, { maxOutputBytes: Number.POSITIVE_INFINITY },
  { timeoutMillis: 2_147_483_648 }, { maxOutputBytes: 2_147_483_648 },
])('rejects unbounded or invalid query limits before accessing the OS: %j', async (limits) => {
  await expect(collectSystemInfo({ ...options(), ...limits })).rejects.toMatchObject({ code: 'DEVICE_INFO_INVALID_LIMIT' })
  expect(os.platform).not.toHaveBeenCalled()
  expect(querySystem).not.toHaveBeenCalled()
})

it.each([1, 2_147_483_647])('accepts query limits at the supported endpoint %s', async (limit) => {
  outputs()
  const configuration = { ...options(), timeoutMillis: limit, maxOutputBytes: limit }
  await collectSystemInfo(configuration)
  expect(querySystem).toHaveBeenCalledTimes(3)
  for (const [, , received] of vi.mocked(querySystem).mock.calls) expect(received).toBe(configuration)
})

it.each(['To Be Filled By O.E.M.', ' Default string ', 'System Manufacturer', 'System Product Name', 'Not Specified', 'Not Applicable', 'Unknown', 'None', ' '])('omits OEM placeholder %s without inventing a model', async (placeholder) => {
  outputs(windows, processors, { manufacturer: placeholder, model: placeholder })
  const result = await collectSystemInfo(options())
  expect(result).not.toHaveProperty('manufacturer')
  expect(result).not.toHaveProperty('model')
  expect(result.missing).toEqual({ manufacturer: 'unavailable', model: 'unavailable', modelName: 'unsupported' })
})

it('retains a Windows manufacturer when the system supplies no model', async () => {
  outputs(windows, processors, { manufacturer: ' Fixture Manufacturer ', model: null })
  const result = await collectSystemInfo(options())
  expect(result.manufacturer).toBe('Fixture Manufacturer')
  expect(result.missing.model).toBe('unavailable')
})

it('requests UTF-8 output for Windows hardware names and preserves their original spelling', async () => {
  outputs(windows, processors, { manufacturer: '厂商', model: '機種 A' })
  const result = await collectSystemInfo(options())
  expect(result).toMatchObject({ manufacturer: '厂商', model: '機種 A' })
  const hardwareQuery = vi.mocked(querySystem).mock.calls[2]!
  expect(Buffer.from(hardwareQuery[1][3]!, 'base64').toString('utf16le')).toContain('[Console]::OutputEncoding = [System.Text.Encoding]::UTF8')
})

it('isolates malformed Windows hardware output from CPU and OS results', async () => {
  outputs(windows, processors, { manufacturer: 4, model: 'Fixture Model' })
  const result = await collectSystemInfo(options())
  expect(result.osVersion).toBe('10.0.26300.9457')
  expect(result.physicalCpuCount).toBe(14)
  expect(result.missing).toEqual({ manufacturer: 'invalid-value', model: 'invalid-value', modelName: 'unsupported' })
})

it('excludes macOS serial numbers and UUIDs from the returned snapshot', async () => {
  vi.mocked(os.platform).mockReturnValue('darwin')
  vi.mocked(querySystem).mockResolvedValueOnce({ kind: 'value', stdout: macVersion })
    .mockResolvedValueOnce({ kind: 'value', stdout: macCpu })
  const result = await collectSystemInfo(options())
  expect(result.modelName).toBe('MacBook Pro')
  expect(JSON.stringify(result)).not.toMatch(/excluded|serial|uuid/i)
})

it.each(['timeout', 'output-limit', 'query-failed'] as const)('preserves the macOS model when system_profiler fails with %s', async (reason) => {
  vi.mocked(os.platform).mockReturnValue('darwin')
  vi.mocked(querySystem).mockResolvedValueOnce({ kind: 'value', stdout: macVersion })
    .mockResolvedValueOnce({ kind: 'value', stdout: macCpu })
    .mockResolvedValueOnce({ kind: 'missing', reason })
  const result = await collectSystemInfo(options())
  expect(result.model).toBe('Mac16,1')
  expect(result.missing.modelName).toBe(reason)
  expect(result.missing).not.toHaveProperty('model')
})

it('uses the explicit profiler model when sysctl cannot supply it', async () => {
  vi.mocked(os.platform).mockReturnValue('darwin')
  vi.mocked(querySystem).mockResolvedValueOnce({ kind: 'value', stdout: macVersion })
    .mockResolvedValueOnce({ kind: 'missing', reason: 'query-failed' })
    .mockResolvedValueOnce({ kind: 'value', stdout: JSON.stringify({ SPHardwareDataType: [{ machine_name: 'MacBook Pro', machine_model: 'Mac16,8' }] }) })
  const result = await collectSystemInfo(options())
  expect(result).toMatchObject({ model: 'Mac16,8', modelName: 'MacBook Pro', missing: { physicalCpuCount: 'query-failed' } })
  expect(result.missing).not.toHaveProperty('model')
})

it.each(['not JSON', '{}', '{"SPHardwareDataType":[]}', '{"SPHardwareDataType":[{"machine_name":3}]}'])('isolates invalid macOS hardware JSON: %s', async (stdout) => {
  vi.mocked(os.platform).mockReturnValue('darwin')
  vi.mocked(querySystem).mockResolvedValueOnce({ kind: 'value', stdout: macVersion })
    .mockResolvedValueOnce({ kind: 'value', stdout: macCpu })
    .mockResolvedValueOnce({ kind: 'value', stdout })
  const result = await collectSystemInfo(options())
  expect(result.model).toBe('Mac16,1')
  expect(result.missing.modelName).toBe('invalid-value')
})

it('leaves the friendly name absent when macOS reports only an identifier', async () => {
  vi.mocked(os.platform).mockReturnValue('darwin')
  vi.mocked(querySystem).mockResolvedValueOnce({ kind: 'value', stdout: macVersion })
    .mockResolvedValueOnce({ kind: 'value', stdout: macCpu })
    .mockResolvedValueOnce({ kind: 'value', stdout: '{"SPHardwareDataType":[{}]}' })
  expect((await collectSystemInfo(options())).missing.modelName).toBe('unavailable')
})

it('reads Linux DMI product fields without reading persistent hardware identifiers', async () => {
  vi.mocked(os.platform).mockReturnValue('linux')
  vi.mocked(readSystemFile).mockResolvedValueOnce({ kind: 'value', stdout: ' Fixture Manufacturer\n' })
    .mockResolvedValueOnce({ kind: 'value', stdout: 'Fixture Model\n' })
  const result = await collectSystemInfo(options())
  expect(result).toMatchObject(hardware)
  expect(result.missing).toEqual({ osVersion: 'unsupported', osBuild: 'unsupported', architecture: 'unsupported', physicalCpuCount: 'unsupported', modelName: 'unsupported' })
  expect(vi.mocked(readSystemFile).mock.calls.map(([path]) => path)).toEqual([
    '/sys/class/dmi/id/sys_vendor', '/sys/class/dmi/id/product_name',
  ])
  expect(querySystem).not.toHaveBeenCalled()
})

it('falls back to the Linux device-tree model without deriving a manufacturer or native architecture', async () => {
  vi.mocked(os.platform).mockReturnValue('linux')
  vi.mocked(readSystemFile).mockResolvedValueOnce({ kind: 'missing', reason: 'unavailable' })
    .mockResolvedValueOnce({ kind: 'value', stdout: 'To Be Filled By O.E.M.\n' })
    .mockResolvedValueOnce({ kind: 'value', stdout: 'Fixture Board Model\0' })
  const result = await collectSystemInfo(options())
  expect(result.model).toBe('Fixture Board Model')
  expect(result).not.toHaveProperty('manufacturer')
  expect(result).not.toHaveProperty('architecture')
  expect(result.missing).not.toHaveProperty('model')
  expect(vi.mocked(readSystemFile).mock.lastCall?.[0]).toBe('/proc/device-tree/model')
})

it.each(['unavailable', 'permission-denied', 'timeout', 'output-limit', 'query-failed'] as const)('isolates Linux metadata file failure %s', async (reason) => {
  vi.mocked(os.platform).mockReturnValue('linux')
  vi.mocked(readSystemFile).mockResolvedValue({ kind: 'missing', reason })
  const result = await collectSystemInfo(options())
  expect(result.cpuModel).toBe('Fixture CPU')
  expect(result.missing).toMatchObject({ manufacturer: reason, model: reason })
})

it('does not return an empty Linux device-tree property as a model', async () => {
  vi.mocked(os.platform).mockReturnValue('linux')
  vi.mocked(readSystemFile).mockResolvedValueOnce({ kind: 'missing', reason: 'unavailable' })
    .mockResolvedValueOnce({ kind: 'missing', reason: 'unavailable' })
    .mockResolvedValueOnce({ kind: 'value', stdout: '\0' })
  const result = await collectSystemInfo(options())
  expect(result).not.toHaveProperty('model')
  expect(result.missing.model).toBe('unavailable')
})

it('awaits all Linux reads before cancellation and does not start fallback work', async () => {
  vi.mocked(os.platform).mockReturnValue('linux')
  const vendor = Promise.withResolvers<Awaited<ReturnType<typeof readSystemFile>>>()
  const model = Promise.withResolvers<Awaited<ReturnType<typeof readSystemFile>>>()
  vi.mocked(readSystemFile).mockReturnValueOnce(vendor.promise).mockReturnValueOnce(model.promise)
  const owner = new AbortController()
  const collected = collectSystemInfo({ ...options(), signal: owner.signal })
  const reason = new Error('collection stopped')
  const rejected = expect(collected).rejects.toBe(reason)
  owner.abort(reason)
  vendor.resolve({ kind: 'missing', reason: 'query-failed' })
  model.resolve({ kind: 'missing', reason: 'query-failed' })
  await rejected
  expect(readSystemFile).toHaveBeenCalledTimes(2)
})
