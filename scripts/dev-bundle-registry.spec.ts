/** The registry packs its own macOS application, not the one a developer launches from source. */
import { expect, it, vi } from 'vitest'

const run = vi.hoisted(() => vi.fn())
vi.mock('execa', () => ({ execa: run }))
vi.mock('./gen-official-bundle-catalog.ts', () => ({ generateOfficialBundleCatalog: () => [] }))
vi.mock('./local-bundle-registry.ts', () => ({
  readWorkspacePackages: () => new Map(),
  readReleaseMembers: () => new Map(),
  verifyReleaseVersions() {},
  hostPlatform: () => ({ os: ['darwin'], cpu: ['arm64'] }),
  selectBundleDependencies: () => ({ members: [{ name: '@deepseek-ai/dsh-cua-macos' }] }),
  verifyBuiltBundles() {},
  pnpmInvocationFor: (args: string[]) => ({ command: 'pnpm', args }),
}))

it('skips the source helper only in the registry workspace build', async () => {
  run.mockResolvedValueOnce({ exitCode: 0 }).mockResolvedValueOnce({ exitCode: 31 })
  await expect(import('./dev-bundle-registry.ts')).rejects.toThrow('CUA native build exited with 31')
  expect(run).toHaveBeenNthCalledWith(1, 'pnpm', ['run', 'build:official'],
    expect.objectContaining({ env: { DSH_SKIP_CUA_HELPER_BUILD: '1' } }))
  expect(run).toHaveBeenNthCalledWith(2, 'pnpm', ['--dir', 'packages/computer-use/cua-macos', 'run', 'build:native'],
    expect.objectContaining({ env: {} }))
})
