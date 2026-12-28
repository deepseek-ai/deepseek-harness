/**
 * The Worker's profile preparation: the launcher facts it hands app-boot and the
 * overlay that disables the rows the Worker cannot serve.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import * as appBoot from '@deepseek-ai/dsh-app-boot'
import { join as virtualJoin } from '../src/module-system/posix-path.ts'
import { prepareProfile } from '../src/worker-host.ts'
import type { ImageManifest } from '../src/image-manifest.ts'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('prepareProfile', () => {
  it('composes the Worker overlay that disables the session search index over the bundle layers', () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-worker-profile-'))
    roots.push(root)
    const dir = join(root, 'home', 'profiles', 'web')
    mkdirSync(dir, { recursive: true })
    const loaded: appBoot.Profile = {
      name: 'web',
      dir,
      patchPath: join(dir, 'cordis.patch.yml'),
      patches: [],
      skippedBundles: [],
      layers: [{
        packageName: '@deepseek-ai/dsh-bundle-base',
        packageDir: root,
        patchPaths: [],
        patches: [{ insert: [{ id: 'session-search-sqlite', name: '@deepseek-ai/dsh-session-search-sqlite' }] }],
      }],
    }
    const manifest: ImageManifest = {
      root, profile: 'web', installation: '@deepseek-ai/dsh', lowered: 'test',
      javascriptEntries: 0, visitedEntries: 0, rewrittenEntries: 0, lazy: [],
    }
    const { patches, profile } = prepareProfile({
      ...appBoot,
      boot: () => Promise.reject(new Error('prepareProfile does not boot')),
      loadProfile: () => loaded,
      readProfilePatches: (binName, context, _initial, warn) => appBoot.readProfilePatches(binName, context, loaded, warn),
      loadLayeredEnv: () => ({}),
      reportSkippedBundles: () => {},
    }, { writeFileSync: (path, data) => { writeFileSync(path, data) } }, manifest, root, {})

    // The Worker joins virtual paths with POSIX separators on every host.
    const overlay = virtualJoin(dir, 'webworker.overlay.patch.yml')
    expect(profile.overlayPaths).toEqual([overlay])
    expect(profile.startedBundles).toEqual(['@deepseek-ai/dsh-bundle-base'])
    expect(appBoot.composeEntries([patches as Parameters<typeof appBoot.composeEntries>[0][number]]).find(row => row.id === 'session-search-sqlite'))
      .toMatchObject({ name: '@deepseek-ai/dsh-session-search-sqlite', disabled: true })
  })
})
