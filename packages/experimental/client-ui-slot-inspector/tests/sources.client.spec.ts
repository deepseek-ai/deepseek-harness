// @vitest-environment jsdom
/** Live Slot declaration tree source. */

import { afterEach, expect, it } from 'vitest'
import { SlotTestRuntime } from '@deepseek-ai/dsh-client-test-runtime'
import type { HostObservable, LiveCompositionNode } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-experimental-inspector/client'
import { createSlotTreeSource } from '../src/client/sources.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface SlotFactoryMap {
    'test.factory': { scope: 'root' }
  }
}

const runtimes: SlotTestRuntime[] = []

afterEach(async () => {
  for (const runtime of runtimes.splice(0)) await runtime.dispose()
})

async function setup(): Promise<{
  runtime: SlotTestRuntime
  tree: HostObservable<readonly LiveCompositionNode[]>
}> {
  const runtime = await SlotTestRuntime.create()
  runtimes.push(runtime)
  await runtime.declare({ 'devtools.bottom.tab': { kind: 'list', scope: 'root' } })
  let tree: HostObservable<readonly LiveCompositionNode[]> | undefined
  await runtime.mount({
    inject: ['slots'],
    apply: (ctx) => {
      tree = createSlotTreeSource(ctx)
    },
  })
  if (tree === undefined) throw new Error('tree source was not created')
  return { runtime, tree }
}

function flatten(nodes: readonly LiveCompositionNode[]): LiveCompositionNode[] {
  return nodes.flatMap(node => [node, ...flatten(node.children)])
}

it('refreshes declaration occupants for Slot changes', async () => {
  const { runtime, tree } = await setup()
  runtime.ctx.slots.register({ name: 'devtools.bottom.tab', id: 'first', label: 'First' }, () => null)
  await Promise.resolve()
  const node = flatten(tree.getSnapshot()).find(candidate => candidate.name === 'devtools.bottom.tab')
  expect(node?.type).toBe('slot')
  expect(node && 'occupants' in node ? node.occupants : []).toMatchObject([{ id: 'first', active: true }])
})

it('leaves Factory changes to the next Slot-triggered refresh', async () => {
  const { runtime, tree } = await setup()
  let notified = 0
  tree.subscribe(() => { notified += 1 })
  const dispose = runtime.ctx.slots.registerFactory({ name: 'test.factory', scope: 'root' }, () => null)
  await Promise.resolve()
  expect(notified).toBe(0)
  expect(tree.getSnapshot().some(node => node.type === 'factory' && node.name === 'test.factory')).toBe(false)
  runtime.ctx.slots.register({ name: 'devtools.bottom.tab', id: 'refresh' }, () => null)
  await Promise.resolve()
  expect(notified).toBeGreaterThan(0)
  expect(tree.getSnapshot().some(node => node.type === 'factory' && node.name === 'test.factory')).toBe(true)
  dispose()
  await Promise.resolve()
  expect(tree.getSnapshot().some(node => node.type === 'factory' && node.name === 'test.factory')).toBe(true)
})
