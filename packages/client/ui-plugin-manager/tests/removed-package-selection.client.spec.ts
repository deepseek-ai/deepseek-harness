/** Removal reconciliation waits for confirmed inventory and owns its subscription lifetime. */
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { expect, it, onTestFinished } from 'vitest'
import { followRemovedPackages } from '../src/client/removed-package-selection.ts'
import { createNavigationStore } from '../src/client/navigation-store.ts'

type Inventory = ReturnType<Parameters<typeof followRemovedPackages>[0]['getSnapshot']>
const packages = [{ name: 'first', installed: true }, { name: 'selected', installed: true }]

function fixture() {
  const source = createSnapshotStore<Inventory>({ status: 'ready', busy: [], update: null, packages })
  const navigation = createNavigationStore().create()
  navigation.actions.setTab('installed')
  navigation.actions.setView({ kind: 'package', name: 'selected' })
  const dispose = followRemovedPackages(source, navigation.actions.forgetRemovedPackages)
  onTestFinished(dispose)
  return { source, navigation, dispose }
}

it('clears a removed package or row to the empty detail selection', () => {
  const { source, navigation } = fixture()
  navigation.actions.setView({ kind: 'row', name: 'selected', rowId: 'config', returnTab: 'discover' })
  source.set({ ...source.getSnapshot(), packages: packages.slice(0, 1) })
  expect(navigation.getSnapshot().view).toEqual({ kind: 'empty' })
  expect(navigation.getSnapshot().tab).toBe('installed')
  source.set({ ...source.getSnapshot(), packages })
  expect(navigation.getSnapshot().view).toEqual({ kind: 'empty' })
})

it('recognizes an uninstalled package retained as an inventory entry', () => {
  const { source, navigation } = fixture()
  source.set({ ...source.getSnapshot(), packages: packages.map(pkg => ({ ...pkg, installed: false })) })
  expect(navigation.getSnapshot().view).toEqual({ kind: 'empty' })
})

it('keeps selection when another package is removed or a refresh fails', () => {
  const { source, navigation } = fixture()
  source.set({ ...source.getSnapshot(), status: 'error', packages: [] })
  expect(navigation.getSnapshot().view).toEqual({ kind: 'package', name: 'selected' })
  source.set({ ...source.getSnapshot(), status: 'ready', packages: packages.slice(1) })
  expect(navigation.getSnapshot().view).toEqual({ kind: 'package', name: 'selected' })
})

it('ignores intermediate removal while an operation is running', () => {
  const { source, navigation } = fixture()
  source.set({ ...source.getSnapshot(), busy: ['selected'], packages: [] })
  expect(navigation.getSnapshot().view).toEqual({ kind: 'package', name: 'selected' })
  source.set({ ...source.getSnapshot(), busy: [], packages })
  expect(navigation.getSnapshot().view).toEqual({ kind: 'package', name: 'selected' })
})

it('stops reconciling after disposal', () => {
  const { source, navigation, dispose } = fixture()
  dispose()
  source.set({ ...source.getSnapshot(), packages: [] })
  expect(navigation.getSnapshot().view).toEqual({ kind: 'package', name: 'selected' })
})
