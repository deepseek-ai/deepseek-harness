/** Windows guidance lists background-input limits and fills the shared input-notes slot. */
import { expect, it } from 'vitest'
import { COMMON_GUIDANCE, PLATFORM_INPUT_NOTES } from '@deepseek-ai/dsh-cua/guidance'
import { GUIDANCE, PLATFORM_GUIDANCE, windowsGuidance } from '../src/guidance.ts'
import { Config } from '../src/index.ts'

it('prefixes concise platform guidance before the shared catalog', () => {
  expect(GUIDANCE.startsWith(`${PLATFORM_GUIDANCE}\n\nUse cua`)).toBe(true)
  expect(PLATFORM_GUIDANCE).not.toContain('##')
})

it.each([false, true])('scopes mouse displacement units to the Windows input route (system input %s)', (systemInput) => {
  const text = windowsGuidance(systemInput)
  const move = text.split('\n').find(line => line.startsWith('- mouseMove('))
  expect(move?.includes('[Window messages only] On Windows, moveBy')).toBe(systemInput)
  expect(move).toContain('On Windows, moveBy takes physical pixels. Each move starts from the center of the client area and is clamped to its edges. Windows message coordinates use the receiving window’s DPI.')
  expect(text.includes('With useSystemInput: true, moveBy passes [dx, dy] directly to SendInput. Mouse speed and acceleration settings may affect the actual distance.')).toBe(systemInput)
  expect(text.includes('The selected window must be in front. The pointer may be outside it, including during mouse capture.')).toBe(systemInput)
  expect(text).not.toContain('games with mouse capture')
})

it('resolves independent action policies and explains the configured input scopes', () => {
  const defaults = Config({}).inputGap
  expect(defaults).toEqual({
    show: 'off',
    activate: { quietForMs: 1000, maxWaitMs: 4000, events: 'keyboard' },
    useSystemInput: { quietForMs: 500, maxWaitMs: 1000, events: 'all' },
  })
  expect(Config({ inputGap: { show: 'off' } }).inputGap).toEqual(defaults)
  expect(windowsGuidance(true, defaults)).toContain('`show()` does not wait for an input gap.')
  expect(windowsGuidance(true, defaults)).toContain('`activate()` requires 1000 ms without keyboard input and waits up to 4000 ms.')
  const inputGap = Config({ inputGap: { show: { quietForMs: 100, events: 'all' },
    useSystemInput: { maxWaitMs: 2500, events: 'keyboard' } } }).inputGap
  expect(inputGap.show).toEqual({ quietForMs: 100, maxWaitMs: 2000, events: 'all' })
  expect(inputGap.activate).toEqual(defaults.activate)
  const text = windowsGuidance(true, inputGap, false)
  expect(text).toContain('`show()` requires 100 ms without desktop input and waits up to 2000 ms.')
  expect(text).toContain('An action using `useSystemInput: true` requires 500 ms without keyboard input and waits up to 2500 ms.')
  expect(text).toContain('Explicit releases skip this check.')
  expect(text).not.toContain('first subsequent interaction')
  expect(windowsGuidance(false, inputGap)).not.toContain('useSystemInput')
  expect(windowsGuidance(false, inputGap)).toContain('first subsequent interaction')
})

it.each(['show', 'activate', 'useSystemInput'])('rejects invalid %s quiet intervals, budgets and event scopes', (action) => {
  for (const field of ['quietForMs', 'maxWaitMs']) {
    for (const value of [0, -1, 0.5, 2 ** 31, '500']) {
      expect(() => Config({ inputGap: { [action]: { [field]: value } } })).toThrow()
    }
  }
  expect(() => Config({ inputGap: { [action]: { events: 'mouse' } } })).toThrow()
  expect(() => Config({ inputGap: { [action]: 'none' } })).toThrow()
  if (action !== 'show') expect(() => Config({ inputGap: { [action]: 'off' } })).toThrow()
})

it('fills the shared input-notes slot with background-input limits', () => {
  expect(COMMON_GUIDANCE).toContain(PLATFORM_INPUT_NOTES)
  expect(GUIDANCE).not.toContain(PLATFORM_INPUT_NOTES)
  for (const term of ['PostMessage', 'AttachThreadInput', 'EnableMouseInPointer', 'UWP', 'WPF', 'WinUI', 'Chromium']) {
    expect(GUIDANCE).toContain(term)
  }
})
