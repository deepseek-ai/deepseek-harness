/** Office and Computer Use share the Desktop frame receiver. */
import { fileURLToPath } from 'node:url'
import { composeEntries, loadOverlayPatches } from '@deepseek-ai/dsh-app-boot'
import { expect, it } from 'vitest'

it('enables the shared frame receiver independently of the Computer Use switch', () => {
  const web = loadOverlayPatches('web', fileURLToPath(new URL('../../../bundle/web-app/cua.patch.yml', import.meta.url)))
  const office = loadOverlayPatches('office', fileURLToPath(new URL('../cordis.patch.yml', import.meta.url)))
  const receivers = (rows: ReturnType<typeof composeEntries>) => (rows.find(row => row.id === 'cua-runtime')!.config as ReturnType<typeof composeEntries>)
    .filter(row => row.id === 'frame-forwarding')
  expect(receivers(composeEntries([web]))[0]?.inject).toEqual(['cuaEnabled'])
  const rows = composeEntries([web, office])
  expect(receivers(rows)).toMatchObject([{ name: '@deepseek-ai/dsh-frame-forwarding', inject: [] }])
  expect(rows).toContainEqual({ id: 'office-preview', name: '@deepseek-ai/dsh-client-ui-office-frame-forwarding' })
})
