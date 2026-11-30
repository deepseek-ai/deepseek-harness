/** Windows guidance lists background-input limits and fills the shared input-notes slot. */
import { expect, it } from 'vitest'
import { COMMON_GUIDANCE, PLATFORM_INPUT_NOTES } from '@deepseek-ai/dsh-cua/guidance'
import { GUIDANCE, PLATFORM_GUIDANCE } from '../src/guidance.ts'

it('prefixes concise platform guidance before the shared catalog', () => {
  expect(GUIDANCE.startsWith(`${PLATFORM_GUIDANCE}\n\nUse cua`)).toBe(true)
  expect(PLATFORM_GUIDANCE).not.toContain('##')
})

it('fills the shared input-notes slot with background-input limits', () => {
  expect(COMMON_GUIDANCE).toContain(PLATFORM_INPUT_NOTES)
  expect(GUIDANCE).not.toContain(PLATFORM_INPUT_NOTES)
  for (const term of ['PostMessage', 'AttachThreadInput', 'EnableMouseInPointer', 'UWP', 'WPF', 'WinUI', 'Chromium']) {
    expect(GUIDANCE).toContain(term)
  }
})
