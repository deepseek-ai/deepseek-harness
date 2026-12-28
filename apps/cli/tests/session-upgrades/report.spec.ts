/** The report measures persisted evidence against the tagged release inventory. */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { catalog, loadCase } from './catalog.ts'
import { mixed, mixedCases } from './fuzz.ts'
import { inventory, observed, renderReport, saveReport, type RunReport } from './report.ts'
import { caseId, scenarios } from './scenarios.ts'
import { workspace } from './workspace.ts'

describe('release coverage', () => {
  it('has a successful recording for every declared tool and evidence for every profile, preset and event', async () => {
    const versions = new Set(scenarios.map(row => row.version))
    expect(inventory.map(r => r.version)).toEqual([...versions].sort((a, b) => a.localeCompare(b, 'en', { numeric: true })))
    const covered = { tools: new Set<string>(), events: new Set<string>(), profiles: new Set<string>(), presets: new Set<string>() }
    const labels = new Set<string>()
    for (const entry of scenarios) {
      const evidence = observed(await loadCase(catalog, entry))
      const release = inventory.find(r => r.version === entry.version)!
      for (const event of evidence.events) if (release.events.includes(event)) covered.events.add(event)
      for (const tool of evidence.tools) if (release.tools.includes(tool)) covered.tools.add(tool)
      for (const label of evidence.mechanisms) labels.add(label)
      expect(release.profiles).toContain(evidence.profile)
      covered.profiles.add(evidence.profile)
      if (evidence.preset) {
        expect(release.presets).toContain(evidence.preset)
        covered.presets.add(evidence.preset)
      }
    }
    const minimum = { tools: 104, events: 69, profiles: 6, presets: 6 }
    for (const field of ['tools', 'events', 'profiles', 'presets'] as const) {
      const union = new Set(inventory.flatMap(row => row[field]))
      expect(union.size).toBeGreaterThanOrEqual(minimum[field])
      expect(covered[field]).toEqual(union)
    }
    expect([...covered.tools].filter(t => !inventory.at(-1)!.tools.includes(t))).toEqual(expect.arrayContaining([
      'ralph', 'workflow', 'report', 'followup_task', 'spawn_teammate', 'working_directory', 'create_worktree',
    ]))
    expect([...labels]).toEqual(expect.arrayContaining([
      'Tool mode / native', 'Tool mode / code', 'Tool mode / both', 'Tool mode / ptc',
      'Agents / Ralph handoff', 'Agents / Parallel workflow', 'Agents / Nested delegation', 'Goals / Automatic round',
      'Permission / read-only', 'Permission / workspace-write', 'Permission / danger-full-access', 'Permission / auto',
      'Approval / cancelled', 'Approval / rejected', 'Approval / allowed-once', 'Approval / unavailable',
      'History / rewind', 'History / side', 'History / fork', 'Recovery / Pending tool call',
    ]))
  })

  it('distinguishes the private Team overlay, rejected calls and calls interrupted in flight', async () => {
    const observe = async (id: string) => observed(await loadCase(catalog, scenarios.find(s => caseId(s) === id)!))
    const old = await observe('0.1.0-rc.8-team-wakeup')
    expect(old.supplemental).toBe(true)
    expect(old.tools).toContain('followup_task')
    expect((await observe('0.3.0-rc.4-removed-tool')).tools).toEqual(['working_directory!', 'glob'])
    expect((await observe('0.4.0-rc.1-open-call')).tools).toEqual(['web_search?'])
    const delegation = await observe('0.4.0-rc.1-delegate-dsh-sdk')
    expect(delegation).toMatchObject({ sessions: 2, peers: 1, children: 0 })
  })

  it('stores reproducible seeds across all generations and bounds arbitrary new traces', () => {
    expect(new Set(mixedCases.map(s => s.format))).toEqual(new Set([0, 2, 3, 4]))
    expect(mixedCases.some(s => s.parallel && s.fault === 'interrupt')).toBe(true)
    for (const entry of mixedCases) expect(mixed(entry, entry.name.slice(4))).toEqual(entry)
    const sample = mixedCases[0]!
    for (const seed of ['000000000000', 'ffffffffffff', '010606060606', '040303030303']) {
      const trace = mixed(sample, seed)
      expect(trace.calls.length).toBeLessThanOrEqual(14)
      if (trace.readOnly) expect(trace.expected).toEqual(trace.files)
    }
    expect(() => mixed(sample, '../bad-input')).toThrow('six-byte seed')
  })

  it('preserves hostile error text as data and will not overwrite an earlier report', async () => {
    await using paths = await workspace()
    const reason = '</script><script>alert("test")</script> $&'
    const report: RunReport = {
      command: 'replay', live: false, candidate: 'test', total: 1, passed: 0, issues: [],
      results: [{ name: 'one', writerVersion: '0.1.0-rc.2', passed: false, stage: 'replay', reason, retry: 'try again' }],
    }
    const html = renderReport(report)
    expect(html).not.toContain(reason)
    const data = html.match(/<script id="data" type="application\/json">(.*)<\/script>/)?.[1]
    expect(JSON.parse(data!)).toMatchObject(report)
    const path = join(paths.root, 'report.html')
    await saveReport(path, report)
    await expect(saveReport(path, { ...report, results: [] })).rejects.toMatchObject({ code: 'EEXIST' })
    expect(await readFile(path, 'utf8')).toBe(html)
  })
})
