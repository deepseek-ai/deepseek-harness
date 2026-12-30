/** Profile watches share HMR's queue and readiness barrier without waiting for package installation. */
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context, FiberState } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Timer from '@deepseek-ai/cordis-plugin-timer'
import { boot, initProfile, readProfileManifest, readProfilePatches, type ProfileContext } from '@deepseek-ai/dsh-app-boot'
import { withFileLock } from '@deepseek-ai/dsh-atomic-write'
import { FSWatcher } from 'chokidar'
import { expect, it, onTestFinished, vi } from 'vitest'
import Hmr from '../src/index.ts'

const watchers = vi.hoisted(() => [] as FSWatcher[])
vi.mock('chokidar', async (original) => {
  const native = await original<typeof import('chokidar')>()
  return { ...native, watch: () => {
    const watcher = new native.FSWatcher()
    watchers.push(watcher)
    queueMicrotask(() => watcher.emit('ready'))
    return watcher
  } }
})

/** An overlay file's content, or the empty home patch named directly or through a linked directory. */
type Overlay = string | { home: 'path' | 'link' }

/** Write each overlay beside the home patch. */
async function fixture(beforeWatch?: (profile: ProfileContext) => void, overlays: readonly Overlay[] = []) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'hmr-profile-')))
  const dir = join(home, 'profiles', 'test')
  initProfile(dir, [])
  writeFileSync(join(dir, 'cordis.yml'), '[]\n')
  const homePatch = join(home, 'cordis.patch.yml')
  const overlayPaths = overlays.map((overlay, index) => {
    if (typeof overlay === 'string') {
      const path = join(home, `overlay-${index}.yml`)
      writeFileSync(path, overlay)
      return path
    }
    writeFileSync(homePatch, '[]\n')
    if (overlay.home === 'path') return homePatch
    // A directory junction aliases the home patch on every platform without file-symlink privileges.
    const alias = join(home, `alias-${index}`)
    symlinkSync(home, alias, 'junction')
    return join(alias, 'cordis.patch.yml')
  })
  const profile: ProfileContext = {
    name: 'test', dir, patchPath: join(dir, 'cordis.patch.yml'), home, cwd: home,
    installAnchor: join(home, 'package.json'), startedBundles: [], overlayPaths, telemetryDisabledEnv: undefined,
  }
  const rows = [{ insert: [
    { id: 'timer', name: 'cordis:timer' },
    { id: 'hmr', name: 'cordis:hmr', config: { root: [] } },
    { id: 'probe', name: 'cordis:probe', config: { value: 'initial' } },
  ] }]
  writeFileSync(profile.patchPath, JSON.stringify(rows))
  let commit: (() => void) | undefined
  const start = watchers.length
  const ctx = await boot('test', join(dir, 'cordis.yml'), readProfilePatches('test', profile), (host) => {
    beforeWatch?.(profile)
    host.provide('profileContext', profile)
    host.provide('appReady', { onReady(listener) { commit = listener; return () => { commit = undefined } } })
    host.loader.builtins.timer = Timer
    host.loader.builtins.hmr = Hmr
    host.loader.builtins.probe = { apply(ctx: Context, config: { value: string }) { ctx.provide('profileProbe', config.value) } }
  })
  onTestFinished(async () => { await ctx.fiber.dispose(); rmSync(home, { recursive: true, force: true }) })
  // Profile, home, and overlay patch watches precede the manifest watch.
  const configWatches = watchers.slice(start, start + 3 + overlayPaths.length)
  const emit = (index: number, filename: string) => { configWatches[index]!.emit('change', filename) }
  const drain = () => ctx.hmr.runExclusive(async () => {})
  return { ctx, profile, dir, home, emit, drain, commit: () => commit?.() }
}

it('waits for application readiness and applies profile, home and manifest changes', async () => {
  const f = await fixture()
  const patches = [{ insert: [
    { id: 'timer', name: 'cordis:timer' }, { id: 'hmr', name: 'cordis:hmr', config: { root: [] } },
    { id: 'probe', name: 'cordis:probe', config: { value: 'edited' } },
  ] }]
  writeFileSync(f.profile.patchPath, JSON.stringify(patches))
  f.emit(0, f.profile.patchPath)
  let completed = false
  const drained = f.drain().then(() => { completed = true })
  await Promise.resolve(undefined)
  expect(completed).toBe(false)
  expect(f.ctx.get('profileProbe')).toBe('initial')
  f.commit()
  await drained
  expect(f.ctx.get('profileProbe')).toBe('edited')
  const homePatch = join(f.home, 'cordis.patch.yml')
  writeFileSync(homePatch, '- id: probe\n  config: { value: home }\n')
  f.emit(1, homePatch)
  await f.drain()
  expect(f.ctx.get('profileProbe')).toBe('home')
  rmSync(homePatch)
  const manifest = join(f.dir, 'package.json')
  f.emit(1, homePatch)
  await f.drain()
  expect(f.ctx.get('profileProbe')).toBe('edited')
  f.emit(2, manifest)
  await f.drain()
  expect(f.ctx.get('profileProbe')).toBe('edited')
})

it('applies configuration while a CLI operation holds the package writer lock', async () => {
  const f = await fixture()
  f.commit()
  await withFileLock(join(f.dir, 'package.json'), async () => {
    const original = readFileSync(f.profile.patchPath, 'utf8')
    writeFileSync(f.profile.patchPath, original.replace('initial', 'during-install'))
    f.emit(0, f.profile.patchPath)
    await f.drain()
    expect(f.ctx.get('profileProbe')).toBe('during-install')
  })
})

it('ignores dependency-only manifest changes and reloads a changed bundle list', async () => {
  const f = await fixture()
  f.commit()
  const include = [...f.ctx.loader.entries()].find(entry => entry.id === 'include')!
  const update = vi.spyOn(include, 'update')
  onTestFinished(() => { update.mockRestore() })
  const manifestPath = join(f.dir, 'package.json')
  const manifest = readProfileManifest('test', f.dir)
  manifest.dependencies = { added: '1.0.0' }
  delete manifest.dsh!.profile!.bundles
  writeFileSync(manifestPath, JSON.stringify(manifest))
  f.emit(2, manifestPath)
  await f.drain()
  expect(update).not.toHaveBeenCalled()
  const packageDir = join(f.dir, 'node_modules', 'added')
  mkdirSync(packageDir, { recursive: true })
  writeFileSync(join(packageDir, 'package.json'), JSON.stringify({ name: 'added', dsh: { bundle: { patch: './cordis.patch.yml' } } }))
  writeFileSync(join(packageDir, 'cordis.patch.yml'), '- insert:\n    - id: bundled\n      name: cordis:probe\n      disabled: true\n')
  manifest.dsh!.profile!.bundles = ['added']
  writeFileSync(manifestPath, JSON.stringify(manifest))
  f.emit(2, manifestPath)
  await f.drain()
  expect(update).toHaveBeenCalledOnce()
  f.emit(0, f.profile.patchPath)
  await f.drain()
  expect(update).toHaveBeenCalledOnce()
  expect([...f.ctx.loader.entries()].some(entry => entry.id === 'include:bundled')).toBe(true)
})

it('rejects queued mutations and ignores late patch events while Include still owns active HMR', async () => {
  const f = await fixture()
  f.commit()
  const hmr = f.ctx.hmr
  const provider = [...f.ctx.loader.entries()].find(entry => entry.id === 'include:hmr')!.fiber!
  const reconcile = vi.spyOn(hmr, 'reconcileProfile')
  const change = vi.fn(async () => {})
  const queued = hmr.runExclusive(change)
  const shutdown = f.ctx.fiber.dispose()
  expect(f.ctx.fiber.state).toBe(FiberState.UNLOADING)
  expect(provider.state).toBe(FiberState.ACTIVE)
  f.emit(0, f.profile.patchPath)
  await expect(queued).rejects.toThrow('HMR is disposed')
  await shutdown
  expect(change).not.toHaveBeenCalled()
  expect(reconcile).not.toHaveBeenCalled()
})

it('stops a recomposition waiting for a loading plugin as soon as root teardown starts', async () => {
  const f = await fixture()
  f.commit()
  const entered = Promise.withResolvers<undefined>()
  const gate = Promise.withResolvers<undefined>()
  f.ctx.loader.builtins.slow = { async apply() { entered.resolve(undefined); await gate.promise } }
  const reconcile = vi.spyOn(f.ctx.hmr, 'reconcileProfile')
  const rows = JSON.parse(readFileSync(f.profile.patchPath, 'utf8')) as [{ insert: object[] }]
  rows[0].insert.push({ id: 'slow', name: 'cordis:slow' })
  writeFileSync(f.profile.patchPath, JSON.stringify(rows))
  f.emit(0, f.profile.patchPath)
  await entered.promise
  // The recomposition now waits for the Loader, which waits for the loading plugin.
  const waiting = Promise.withResolvers<undefined>()
  const settle = f.ctx.loader.await.bind(f.ctx.loader)
  vi.spyOn(f.ctx.loader, 'await').mockImplementation(() => { waiting.resolve(undefined); return settle() })
  await waiting.promise
  const shutdown = f.ctx.fiber.dispose()
  try {
    // The recomposition stops waiting as soon as root teardown starts, while the plugin is still loading.
    const outcome = await Promise.race([
      (reconcile.mock.results[0]!.value as Promise<unknown>).then(() => 'resolved', (error: unknown) => error),
      new Promise(resolve => setTimeout(resolve, 1000, 'waiting')),
    ])
    expect(outcome).toMatchObject({ code: 'NOT_LIVE' })
  } finally {
    gate.resolve(undefined)
    await shutdown
  }
})

it('does not resume a patch waiting for readiness when shutdown starts in the ready callback turn', async () => {
  const f = await fixture()
  const reconcile = vi.spyOn(f.ctx.hmr, 'reconcileProfile')
  f.emit(0, f.profile.patchPath)
  await Promise.resolve()
  f.commit()
  await f.ctx.fiber.dispose()
  expect(reconcile).not.toHaveBeenCalled()
})

it('does not enter app-boot when shutdown begins during module comparison', async () => {
  const f = await fixture()
  f.commit()
  const hmr = f.ctx.hmr
  await hmr.runExclusive(async () => {
    const comparison = hmr.reconcileProfile()
    const shutdown = f.ctx.fiber.dispose()
    await expect(comparison).rejects.toThrow('HMR is disposed')
    await shutdown
  })
})

it('does not start profile recomposition when shutdown interrupts a running transaction', async () => {
  const f = await fixture()
  f.commit()
  const hmr = f.ctx.hmr
  await hmr.runExclusive(async () => {
    const shutdown = f.ctx.fiber.dispose()
    await expect(hmr.reconcileProfile()).rejects.toThrow('HMR is disposed')
    await shutdown
  })
})

it('cancels queued reloads when the application exits before readiness', async () => {
  const f = await fixture()
  f.emit(0, f.profile.patchPath)
  await f.ctx.fiber.dispose()
  f.commit()
  expect(f.ctx.get('hmr')).toBeUndefined()
})

it('reports unreadable inputs and recovers after the file is corrected', async () => {
  const f = await fixture()
  f.commit()
  const warn = vi.spyOn(f.ctx.logger, 'warn').mockImplementation(() => {})
  onTestFinished(() => { warn.mockRestore() })
  const original = readFileSync(f.profile.patchPath, 'utf8')
  rmSync(f.profile.patchPath)
  mkdirSync(f.profile.patchPath)
  f.emit(0, f.profile.patchPath)
  await f.drain()
  expect(warn).toHaveBeenCalled()
  rmSync(f.profile.patchPath, { recursive: true })
  writeFileSync(f.profile.patchPath, original)
  f.emit(0, f.profile.patchPath)
  await f.drain()
  expect(readFileSync(f.profile.patchPath, 'utf8')).toBe(original)
})

it('releases profile watches and readiness on provider removal without stopping standalone HMR', async () => {
  const { profile } = await fixture()
  const ctx = new Context()
  ctx.baseUrl = pathToFileURL(profile.dir + '/').href
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.use(Loader)
  await ctx.use(Timer)
  const unsubscribe = vi.fn()
  ctx.provide('appReady', { onReady: () => unsubscribe })
  const hmr = ctx.use(Hmr, { root: [], ignored: [], debounce: 0 })
  await hmr
  for (let i = 0; i < 2; i++) {
    const start = watchers.length
    const active = Promise.withResolvers<undefined>()
    const off = ctx.on('internal/status', (fiber) => {
      if (fiber.parent.fiber === hmr && fiber.state === FiberState.ACTIVE) active.resolve(undefined)
    }, { global: true })
    const provider = ctx.use((host) => { host.provide('profileContext', profile) })
    await provider
    await active.promise
    off()
    const watches = watchers.slice(start)
    expect(watches).toHaveLength(3)
    watches[0]!.emit('change', profile.patchPath)
    await provider.dispose()
    expect(watches.every(watcher => watcher.closed)).toBe(true)
    expect(unsubscribe).toHaveBeenCalledTimes(i + 1)
    expect(hmr.state).toBe(FiberState.ACTIVE)
    await expect(ctx.hmr.runExclusive(() => ctx.hmr.reconcileProfile())).rejects.toThrow('requires profileContext')
  }
})

it('continues a recomposition whose profile scope ends while it runs', async () => {
  const { profile } = await fixture()
  const ctx = new Context()
  ctx.baseUrl = pathToFileURL(profile.dir + '/').href
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.use(Loader)
  await ctx.use(Timer)
  let commit: (() => void) | undefined
  ctx.provide('appReady', { onReady: (listener: () => void) => { commit = listener; return () => {} } })
  const hmr = ctx.use(Hmr, { root: [], ignored: [], debounce: 0 })
  await hmr
  const active = Promise.withResolvers<undefined>()
  const off = ctx.on('internal/status', (fiber) => {
    if (fiber.parent.fiber === hmr && fiber.isReady) active.resolve(undefined)
  }, { global: true })
  const provider = ctx.use((host) => { host.provide('profileContext', profile) })
  await provider
  await active.promise
  off()
  commit?.()
  // End the scope after the stage that stops changed entries and before app-boot restarts them.
  type Contained = (label: string, step: () => Promise<unknown>, fallback: unknown) => Promise<unknown>
  const contained = Reflect.get(ctx.hmr, 'contained') as Contained
  Reflect.set(ctx.hmr, 'contained', (async (label, step, fallback) => {
    if (label === 'expiring failed imports') await provider.dispose()
    return contained.call(ctx.hmr, label, step, fallback)
  }) satisfies Contained)
  const outcome = await ctx.hmr.runExclusive(() => ctx.hmr.reconcileProfile()).then(() => undefined, (error: unknown) => error)
  expect(Reflect.get(ctx.hmr, 'profileScope')).toBeUndefined()
  // Only shutdown abandons the recomposition; it still reaches app-boot, which this bare tree cannot recompose.
  expect(outcome).toMatchObject({ message: 'dsh: profile reload requires the root Include entry' })
})

it('runs a standalone configuration reload queued before the profile scope ends', async () => {
  const { profile } = await fixture()
  const ctx = new Context()
  ctx.baseUrl = pathToFileURL(profile.dir + '/').href
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.use(Loader)
  await ctx.use(Timer)
  let commit: (() => void) | undefined
  ctx.provide('appReady', { onReady: (listener: () => void) => { commit = listener; return () => {} } })
  const hmr = ctx.use(Hmr, { root: [], ignored: [], debounce: 0 })
  await hmr
  const active = Promise.withResolvers<undefined>()
  const off = ctx.on('internal/status', (fiber) => {
    if (fiber.parent.fiber === hmr && fiber.isReady) active.resolve(undefined)
  }, { global: true })
  const provider = ctx.use((host) => { host.provide('profileContext', profile) })
  await provider
  await active.promise
  off()
  commit?.()
  const refresh = vi.fn(async () => {})
  const start = watchers.length
  await ctx.hmr.watchConfig(join(profile.home, 'standalone.yml'), refresh)
  const hold = Promise.withResolvers<undefined>()
  const holding = ctx.hmr.runExclusive(() => hold.promise)
  watchers[start]!.emit('change', join(profile.home, 'standalone.yml'))
  await provider.dispose()
  hold.resolve(undefined)
  await holding
  await ctx.hmr.runExclusive(async () => {})
  expect(refresh).toHaveBeenCalledOnce()
})

it('runs a standalone configuration reload whose profile ends before application readiness', async () => {
  const { profile } = await fixture()
  const ctx = new Context()
  ctx.baseUrl = pathToFileURL(profile.dir + '/').href
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.use(Loader)
  await ctx.use(Timer)
  let commit: (() => void) | undefined
  ctx.provide('appReady', { onReady: (listener: () => void) => { commit = listener; return () => {} } })
  const hmr = ctx.use(Hmr, { root: [], ignored: [], debounce: 0 })
  await hmr
  const active = Promise.withResolvers<undefined>()
  const off = ctx.on('internal/status', (fiber) => {
    if (fiber.parent.fiber === hmr && fiber.isReady) active.resolve(undefined)
  }, { global: true })
  const provider = ctx.use((host) => { host.provide('profileContext', profile) })
  await provider
  await active.promise
  off()
  const refresh = vi.fn(async () => {})
  const start = watchers.length
  await ctx.hmr.watchConfig(join(profile.home, 'standalone.yml'), refresh)
  // The reload waits for the profile's startup, which never commits before the profile ends.
  watchers[start]!.emit('change', join(profile.home, 'standalone.yml'))
  await provider.dispose()
  expect(commit).toBeDefined()
  await vi.waitFor(() => { expect(refresh).toHaveBeenCalledOnce() })
  expect(refresh).toHaveBeenCalledOnce()
})

it('removes the profile provider without waiting for a recomposition that profile started', async () => {
  const { profile } = await fixture()
  const ctx = new Context()
  ctx.baseUrl = pathToFileURL(profile.dir + '/').href
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.use(Loader)
  await ctx.use(Timer)
  let commit: (() => void) | undefined
  ctx.provide('appReady', { onReady: (listener: () => void) => { commit = listener; return () => {} } })
  const hmr = ctx.use(Hmr, { root: [], ignored: [], debounce: 0 })
  await hmr
  const active = Promise.withResolvers<undefined>()
  const off = ctx.on('internal/status', (fiber) => {
    if (fiber.parent.fiber === hmr && fiber.isReady) active.resolve(undefined)
  }, { global: true })
  const start = watchers.length
  const provider = ctx.use((host) => { host.provide('profileContext', profile) })
  await provider
  await active.promise
  off()
  commit?.()
  const entered = Promise.withResolvers<undefined>()
  const gate = Promise.withResolvers<undefined>()
  vi.spyOn(ctx.hmr, 'reconcileProfile').mockImplementation(async () => {
    entered.resolve(undefined)
    await gate.promise
    return { warnings: [], pending: [] }
  })
  writeFileSync(profile.patchPath, '[]\n')
  watchers[start]!.emit('change', profile.patchPath)
  await entered.promise
  try {
    // A recomposition can wait for the provider being removed, so removing it must not wait for the recomposition.
    const removed = await Promise.race([provider.dispose().then(() => 'removed'), new Promise(resolve => setTimeout(resolve, 1000, 'waiting'))])
    expect(removed).toBe('removed')
  } finally {
    gate.resolve(undefined)
    await ctx.hmr.runExclusive(async () => {})
  }
})

it('rejects a profile launcher that omits application readiness', async () => {
  const ctx = new Context()
  ctx.baseUrl = pathToFileURL(process.cwd() + '/').href
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.use(Loader)
  await ctx.use(Timer)
  ctx.provide('profileContext', {} as ProfileContext)
  await expect(ctx.use(Hmr, { root: [], ignored: [], debounce: 0 })).rejects.toThrow('Profile HMR requires application readiness')
})

it('cancels a queued module notification when startup is interrupted', async () => {
  const f = await fixture()
  const queued = Promise.withResolvers<undefined>()
  const hmr = f.ctx.hmr
  const run = hmr.runExclusive.bind(hmr)
  vi.spyOn(hmr, 'runExclusive').mockImplementation((operation) => { queued.resolve(undefined); return run(operation) })
  watchers.at(-1)!.emit('change', 'pending.mjs')
  await queued.promise
  await f.ctx.fiber.dispose()
  expect(f.ctx.get('hmr')).toBeUndefined()
})

it('logs unchanged inactive entries while applying an unrelated file edit', async () => {
  const f = await fixture()
  f.commit()
  const warn = vi.spyOn(f.ctx.logger, 'warn').mockImplementation(() => {})
  onTestFinished(() => { warn.mockRestore() })
  const initial = readFileSync(f.profile.patchPath, 'utf8')
  const rows = JSON.parse(initial) as { insert: { id: string; name: string }[] }[]
  rows[0]!.insert.push({ id: 'missing', name: './missing.mjs' })
  writeFileSync(f.profile.patchPath, JSON.stringify(rows))
  f.emit(0, f.profile.patchPath)
  await f.drain()
  warn.mockClear()
  writeFileSync(f.profile.patchPath, JSON.stringify(rows).replace('initial', 'edited'))
  f.emit(0, f.profile.patchPath)
  await f.drain()
  expect(f.ctx.get('profileProbe')).toBe('edited')
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('missing ('))
})

it('applies a patch edited after boot parsing but before watcher registration', async () => {
  const f = await fixture((profile) => {
    const original = readFileSync(profile.patchPath, 'utf8')
    writeFileSync(profile.patchPath, original.replace('initial', 'edited-during-boot'))
  })
  expect(f.ctx.get('profileProbe')).toBe('initial')
  f.commit()
  f.emit(0, f.profile.patchPath)
  await f.drain()
  expect(f.ctx.get('profileProbe')).toBe('edited-during-boot')
})

it('applies edited --patch overlays above profile and home patches in argv order', async () => {
  const f = await fixture(undefined, ['- id: probe\n  config: { value: first }\n', '[]\n'])
  f.commit()
  expect(f.ctx.get('profileProbe')).toBe('first')
  const [first, second] = f.profile.overlayPaths
  writeFileSync(second!, '- id: probe\n  config: { value: second }\n')
  f.emit(3, second!)
  await f.drain()
  expect(f.ctx.get('profileProbe')).toBe('second')
  writeFileSync(join(f.home, 'cordis.patch.yml'), '- id: probe\n  config: { value: home }\n')
  writeFileSync(second!, '[]\n')
  f.emit(1, join(f.home, 'cordis.patch.yml'))
  await f.drain()
  expect(f.ctx.get('profileProbe')).toBe('first')
  writeFileSync(first!, '[]\n')
  f.emit(2, first!)
  await f.drain()
  expect(f.ctx.get('profileProbe')).toBe('home')
})

it('keeps the running configuration when an overlay file disappears and recovers when it returns', async () => {
  const f = await fixture(undefined, ['- id: probe\n  config: { value: overlay }\n'])
  f.commit()
  const warn = vi.spyOn(f.ctx.logger, 'warn').mockImplementation(() => {})
  onTestFinished(() => { warn.mockRestore() })
  const [overlay] = f.profile.overlayPaths
  rmSync(overlay!)
  f.emit(2, overlay!)
  await f.drain()
  expect(warn.mock.calls.some(([reason]) => reason instanceof Error && reason.message.includes(`failed to read overlay ${overlay}`))).toBe(true)
  expect(f.ctx.get('profileProbe')).toBe('overlay')
  writeFileSync(overlay!, '- id: probe\n  config: { value: restored }\n')
  f.emit(2, overlay!)
  await f.drain()
  expect(f.ctx.get('profileProbe')).toBe('restored')
})

it('watches a home patch also named by repeated or linked-directory overlays once', async () => {
  const f = await fixture(undefined, [{ home: 'path' }, { home: 'path' }, { home: 'link' }])
  f.commit()
  const homePatch = join(f.home, 'cordis.patch.yml')
  writeFileSync(homePatch, '- id: probe\n  config: { value: home }\n')
  f.emit(1, homePatch)
  await f.drain()
  expect(f.ctx.get('profileProbe')).toBe('home')
})
