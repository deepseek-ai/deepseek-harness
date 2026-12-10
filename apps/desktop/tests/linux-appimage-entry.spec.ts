import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { installLinuxAppImageEntry } from '../src/linux-appimage-entry.ts'

const fixtures: string[] = []
afterEach(async () => { await Promise.all(fixtures.splice(0).map(dir => rm(dir, { recursive: true, force: true }))) })

it('registers the outer AppImage, refreshes a moved image, and preserves an externally managed entry', async () => {
  const root = await mkdtemp(join(tmpdir(), 'appimage-entry-'))
  fixtures.push(root)
  const resources = join(root, 'resources')
  const data = join(root, 'data')
  const entry = join(data, 'applications/deepseek-harness.desktop')
  await mkdir(resources)
  await writeFile(join(resources, 'icon.png'), 'icon-bytes')
  await writeFile(join(root, 'deepseek-harness.desktop'), '[Desktop Entry]\nExec=AppRun %U\nIcon=deepseek-harness\nMimeType=x-scheme-handler/dsh;\n')
  const refresh = vi.fn(async (_directory: string) => {})
  await installLinuxAppImageEntry(data, '/downloads/My 100%.AppImage', resources, refresh)
  expect(await readFile(entry, 'utf8')).toContain('Exec=/usr/bin/env -- "/downloads/My 100%%.AppImage" %u')
  expect(await readFile(join(data, 'pixmaps/deepseek-harness.png'), 'utf8')).toBe('icon-bytes')
  const previous = await readFile(entry, 'utf8')
  await installLinuxAppImageEntry(data, '/downloads/My 100%.AppImage', resources, refresh)
  expect(await readFile(entry, 'utf8')).toBe(previous)
  expect(refresh.mock.calls).toEqual([[join(data, 'applications')], [join(data, 'applications')]])
  await installLinuxAppImageEntry(data, '/moved/AppImage', resources, refresh)
  expect(await readFile(entry, 'utf8')).toContain('Exec=/usr/bin/env -- "/moved/AppImage" %u')
  await writeFile(entry, '[Desktop Entry]\nExec=user-launcher %u\n')
  await installLinuxAppImageEntry(data, '/another/AppImage', resources, refresh)
  refresh.mockRejectedValueOnce(Object.assign(new Error('update-desktop-database missing'), { code: 'ENOENT' }))
  await expect(installLinuxAppImageEntry(data, '/another/AppImage', resources, refresh)).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await readFile(entry, 'utf8')).toBe('[Desktop Entry]\nExec=user-launcher %u\n')
})
