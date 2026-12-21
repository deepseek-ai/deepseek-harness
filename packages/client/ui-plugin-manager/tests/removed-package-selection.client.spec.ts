/** Removal and upgrade reconciliation wait for confirmed Host inventory and own their subscription lifetime. */
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { expect, it, onTestFinished } from 'vitest'
import { followCompletedUpgrades, followRemovedPackages } from '../src/client/removed-package-selection.ts'
import { createNavigationStore } from '../src/client/navigation-store.ts'

type Inventory = ReturnType<Parameters<typeof followRemovedPackages>[0]['getSnapshot']>
const packages = [{ name: 'first', installed: true }, { name: 'selected', installed: true }]
const IDLE_INSTALL: Inventory['install'] = { phase: 'idle', installed: null, subject: null }
const APPLIED_CHANGE = { changed: true, stage: 'install' as const, target: 'bundle' as const, application: 'applied' as const }
const FAILED_CHANGE = { changed: false, stage: 'install' as const, target: 'bundle' as const, application: 'failed' as const }
const INSTALLED_RESULT = {
  from: '1.0.0',
  to: '2.0.0',
  step: 'install' as const,
  result: APPLIED_CHANGE,
}

function fixture() {
  const source = createSnapshotStore<Inventory>({ status: 'ready', busy: [], update: null, install: IDLE_INSTALL, packages })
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

it('ignores intermediate removal while busy, updating, or installing', () => {
  const { source, navigation } = fixture()
  source.set({ ...source.getSnapshot(), busy: ['selected'], packages: [] })
  expect(navigation.getSnapshot().view).toEqual({ kind: 'package', name: 'selected' })
  source.set({ ...source.getSnapshot(), busy: [], packages })
  expect(navigation.getSnapshot().view).toEqual({ kind: 'package', name: 'selected' })

  source.set({
    ...source.getSnapshot(),
    update: { packageName: 'selected', from: '1.0.0', to: '2.0.0', source: { kind: 'registry', registry: null }, phase: 'running', steps: [], result: null, outputOpen: false },
    packages: packages.slice(0, 1),
  })
  expect(navigation.getSnapshot().view).toEqual({ kind: 'package', name: 'selected' })
  source.set({
    ...source.getSnapshot(),
    update: { ...source.getSnapshot().update!, phase: 'done', result: INSTALLED_RESULT },
    packages,
  })
  expect(navigation.getSnapshot().view).toEqual({ kind: 'package', name: 'selected' })

  source.set({ ...source.getSnapshot(), update: null, install: { phase: 'checking', installed: null, subject: null }, packages: packages.slice(0, 1) })
  expect(navigation.getSnapshot().view).toEqual({ kind: 'package', name: 'selected' })
  source.set({ ...source.getSnapshot(), install: { phase: 'starting', installed: null, subject: null }, packages: packages.slice(0, 1) })
  expect(navigation.getSnapshot().view).toEqual({ kind: 'package', name: 'selected' })
  source.set({ ...source.getSnapshot(), install: { phase: 'applying', installed: null, subject: null }, packages: packages.slice(0, 1) })
  expect(navigation.getSnapshot().view).toEqual({ kind: 'package', name: 'selected' })
  source.set({ ...source.getSnapshot(), install: { phase: 'done', installed: 'selected', subject: null }, packages })
  expect(navigation.getSnapshot().view).toEqual({ kind: 'package', name: 'selected' })
  source.set({ ...source.getSnapshot(), install: IDLE_INSTALL, packages })
  expect(navigation.getSnapshot().view).toEqual({ kind: 'package', name: 'selected' })

  // A lingering hidden `done` install does not block clearing selection when that bundle is later uninstalled.
  source.set({ ...source.getSnapshot(), install: { phase: 'done', installed: 'selected', subject: null }, packages })
  source.set({ ...source.getSnapshot(), packages: packages.slice(0, 1) })
  expect(navigation.getSnapshot().view).toEqual({ kind: 'empty' })
})

it('stops reconciling after disposal', () => {
  const { source, navigation, dispose } = fixture()
  dispose()
  source.set({ ...source.getSnapshot(), packages: [] })
  expect(navigation.getSnapshot().view).toEqual({ kind: 'package', name: 'selected' })
})

it('opens the upgraded package after registry, Git, or catalog upgrades and ignores failed or plain installs', () => {
  const source = createSnapshotStore<Inventory>({ status: 'ready', busy: [], update: null, install: IDLE_INSTALL, packages })
  const navigation = createNavigationStore().create()
  const dispose = followCompletedUpgrades(source, navigation.actions.openUpgradedPackage)
  onTestFinished(dispose)

  navigation.actions.setTab('discover')
  navigation.actions.setView({ kind: 'tabPage', tab: 'discover', page: 'detail' })
  const runningUpdate = {
    packageName: 'selected', from: '1.0.0', to: '2.0.0',
    source: { kind: 'git' as const, spec: 'git+https://git.example/o/p.git#abc' },
    phase: 'running' as const, steps: [], result: null, outputOpen: false,
  }
  source.set({ ...source.getSnapshot(), update: runningUpdate })
  expect(navigation.getSnapshot().tab).toBe('discover')
  // Failed update leaves navigation unchanged.
  source.set({ ...source.getSnapshot(), update: { ...runningUpdate, phase: 'done', result: { from: '1.0.0', to: '2.0.0', step: 'install', result: FAILED_CHANGE } } })
  expect(navigation.getSnapshot().tab).toBe('discover')

  // Successful update jumps to Installed and selects the upgraded package.
  source.set({ ...source.getSnapshot(), update: runningUpdate })
  source.set({ ...source.getSnapshot(), update: { ...runningUpdate, phase: 'done', result: INSTALLED_RESULT } })
  expect(navigation.getSnapshot().tab).toBe('installed')
  expect(navigation.getSnapshot().view).toEqual({ kind: 'package', name: 'selected' })

  // Staying on the same installed package keeps detail tab and scroll position untouched.
  navigation.actions.setDetailTab('selected', 'overview')
  navigation.actions.setDetailScrollTop(180)
  source.set({ ...source.getSnapshot(), update: runningUpdate })
  source.set({ ...source.getSnapshot(), update: { ...runningUpdate, phase: 'done', result: INSTALLED_RESULT } })
  expect(navigation.getSnapshot().detailTabs['selected']).toBe('overview')
  expect(navigation.getSnapshot().detailScrollTop).toBe(180)

  // Plain install (without catalog selection) does not jump away from the active view.
  navigation.actions.setView({ kind: 'empty' })
  source.set({ ...source.getSnapshot(), update: null, install: { phase: 'running', installed: null, subject: null } })
  source.set({ ...source.getSnapshot(), install: { phase: 'done', installed: 'first', subject: null } })
  expect(navigation.getSnapshot().view).toEqual({ kind: 'empty' })

  // Catalog install/update (carrying selection) jumps directly to the installed package.
  source.set({
    ...source.getSnapshot(),
    install: {
      phase: 'running', installed: null,
      subject: { status: 'accepted', kind: 'registry', name: 'first', version: '2.0.0', bundle: true, spec: 'first@2.0.0', registry: null, selection: true },
    },
  })
  source.set({
    ...source.getSnapshot(),
    install: { ...source.getSnapshot().install, phase: 'done', installed: 'first' },
  })
  expect(navigation.getSnapshot().tab).toBe('installed')
  expect(navigation.getSnapshot().view).toEqual({ kind: 'package', name: 'first' })

  dispose()
  navigation.actions.setView({ kind: 'empty' })
  source.set({ ...source.getSnapshot(), update: runningUpdate })
  source.set({ ...source.getSnapshot(), update: { ...runningUpdate, phase: 'done', result: INSTALLED_RESULT } })
  expect(navigation.getSnapshot().view).toEqual({ kind: 'empty' })
})
