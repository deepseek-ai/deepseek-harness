// @vitest-environment jsdom
/** Whole-client boot over the real web-app browser roster: both picking surfaces register unconditionally, and the adaptive picker occupies the directory flows only from the boot advertisement. */
import { afterEach, expect, vi } from 'vitest'
import { cleanup } from '@testing-library/react'
import { createClientTest, webApp } from '@deepseek-ai/dsh-client-test-runtime/src/assembly/index.ts'

const test = createClientTest({ roster: webApp })

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const HOLES = [
  'conversation.hero.workspace.directoryFlow', 'sidebar.workspaces.directoryFlow', 'workspace.picker.directoryFlow',
] as const
const FACTORIES = ['directoryPicker.browse', 'directoryPicker.native'] as const

test('both provider Factories register with no backend mounted and no advertisement; no hole is occupied', async ({ start }) => {
  const client = await start()
  for (const name of FACTORIES) {
    expect(client.ctx.slots.snapshot(`factory:${name}`)).toMatchObject([{ type: 'factory', name, scope: 'root' }])
  }
  expect(client.ctx.slots.snapshot('factory:directoryPicker.flow')).toEqual([])
  for (const hole of HOLES) expect(client.ctx.slots.entries(hole)).toEqual([])
}, 60_000)

test('a native boot advertisement registers the unified Factory and occupies all three holes over the always-registered providers', async ({ start }) => {
  vi.stubGlobal('__DSH_DIRECTORY_PICKER_BACKEND__', { kind: 'native' })
  const client = await start()
  for (const name of [...FACTORIES, 'directoryPicker.flow']) {
    expect(client.ctx.slots.snapshot(`factory:${name}`)).toMatchObject([{ type: 'factory', name, scope: 'root' }])
  }
  for (const hole of HOLES) expect(client.ctx.slots.entries(hole)).toHaveLength(1)
}, 60_000)

test('an unknown advertised kind occupies nothing while both providers stay registered', async ({ start }) => {
  vi.stubGlobal('__DSH_DIRECTORY_PICKER_BACKEND__', { kind: 'future-interaction' })
  const client = await start()
  for (const name of FACTORIES) {
    expect(client.ctx.slots.snapshot(`factory:${name}`)).toMatchObject([{ type: 'factory', name, scope: 'root' }])
  }
  expect(client.ctx.slots.snapshot('factory:directoryPicker.flow')).toEqual([])
  for (const hole of HOLES) expect(client.ctx.slots.entries(hole)).toEqual([])
}, 60_000)
