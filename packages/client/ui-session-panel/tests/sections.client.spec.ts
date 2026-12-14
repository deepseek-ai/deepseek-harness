import { describe, expect, it, vi } from 'vitest'
import type { StoredEntry } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionPanelActivity } from '../src/client/activities.ts'
import { orderSections, projectSections } from '../src/client/sections.ts'
import type { SessionPanelSection } from '../src/client/slots.ts'

function entry(id: string, order: number | undefined, label: StoredEntry['options']['label'], registrant?: string): StoredEntry {
  return {
    component: () => null,
    options: { id, ...order === undefined ? {} : { order }, ...label === undefined ? {} : { label } },
    ...registrant === undefined ? {} : { registrant },
  }
}

function activity(id: string, title: string, order?: number): SessionPanelActivity {
  return {
    id,
    title: () => title,
    ...order === undefined ? {} : { order },
    observe: () => ({ getSnapshot: () => [], subscribe: () => () => {} }),
  }
}

describe('projectSections', () => {
  it('orders slot and activity sections by ascending order, keeping registration order for ties, and resolves locale thunks', () => {
    const report = vi.fn()
    const sections = projectSections([
      entry('later', 100, 'Change requests'),
      entry('first', 0, () => 'Environment'),
      entry('tie', 100, 'Outputs'),
      entry('default', undefined, 'Default order'),
    ], report, [
      activity('jobs', 'Jobs', 300),
      activity('subagents', 'Subagents'),
      // Duplicate id already registered as a custom slot section is skipped.
      activity('later', 'Duplicate', 50),
    ])
    expect(sections).toEqual([
      { id: 'first', label: 'Environment', kind: 'slot' },
      { id: 'default', label: 'Default order', kind: 'slot' },
      { id: 'later', label: 'Change requests', kind: 'slot' },
      { id: 'tie', label: 'Outputs', kind: 'slot' },
      { id: 'subagents', label: 'Subagents', kind: 'activity' },
      { id: 'jobs', label: 'Jobs', kind: 'activity' },
    ])
    expect(report).not.toHaveBeenCalled()
  })

  it('reports and leaves out a slot section or activity that cannot be titled', () => {
    const report = vi.fn()
    const sections = projectSections([
      entry('untitled', 0, undefined, 'acme-plugin'),
      entry('blank', 1, ''),
      entry('titled', 2, 'Titled'),
    ], report, [
      activity('empty-activity', ''),
      activity('valid-activity', 'Valid'),
    ])
    expect(sections).toEqual([
      { id: 'titled', label: 'Titled', kind: 'slot' },
      { id: 'valid-activity', label: 'Valid', kind: 'activity' },
    ])
    expect(report).toHaveBeenCalledTimes(3)
    expect(report.mock.calls[0]?.[0]).toContain('"untitled" from acme-plugin')
    expect(report.mock.calls[1]?.[0]).toContain('"blank" from an unknown registrant')
    expect(report.mock.calls[2]?.[0]).toContain('activity "empty-activity"')
  })
})

describe('orderSections', () => {
  const section = (id: string, kind: SessionPanelSection['kind'] = 'slot'): SessionPanelSection => ({
    id, label: id.toUpperCase(), kind,
  })
  const registered = [section('environment'), section('changes'), section('subagents', 'activity'), section('jobs', 'activity')]
  const ids = (preferred: readonly string[], sections = registered): string[] => orderSections(sections, preferred).map(entry => entry.id)

  it('keeps the registered order, and the same array, while the reader chose none of the live sections', () => {
    expect(orderSections(registered, [])).toBe(registered)
    expect(orderSections(registered, ['gone', 'also-gone'])).toBe(registered)
  })

  it('puts the sections the choice names in its order, ignoring unknown and repeated ids', () => {
    expect(ids(['environment', 'jobs', 'subagents', 'changes'])).toEqual(['environment', 'jobs', 'subagents', 'changes'])
    expect(ids(['jobs', 'gone', 'jobs', 'subagents', 'changes'])).toEqual(['environment', 'jobs', 'subagents', 'changes'])
  })

  it('places a section the choice does not name after the one it follows in the registered order', () => {
    // `changes` has no section before it once Environment is set aside, so it leads; `jobs` follows `subagents`.
    expect(ids(['subagents', 'environment'])).toEqual(['environment', 'changes', 'subagents', 'jobs'])
    expect(ids(['jobs', 'changes'])).toEqual(['environment', 'jobs', 'changes', 'subagents'])
  })

  it('keeps Environment first whatever place the choice or the registered order gives it', () => {
    expect(ids(['jobs', 'subagents', 'environment', 'changes'])).toEqual(['environment', 'jobs', 'subagents', 'changes'])
    // A section registered ahead of Environment still shows after it, with or without a choice.
    const early = [section('early'), ...registered]
    expect(ids([], early)).toEqual(['environment', 'early', 'changes', 'subagents', 'jobs'])
    expect(ids(['jobs', 'early'], early)).toEqual(['environment', 'jobs', 'early', 'changes', 'subagents'])
    // Without an Environment section nothing is held first.
    const without = registered.slice(1)
    expect(orderSections(without, [])).toBe(without)
    expect(ids(['jobs'], without)).toEqual(['changes', 'subagents', 'jobs'])
  })
})
