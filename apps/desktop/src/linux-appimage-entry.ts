/** Per-user freedesktop integration for a directly launched AppImage. */
import { readFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'

const owned = 'X-DeepSeek-Harness-Managed=true'

/**
 * Install the URI handler and icon outside the transient AppImage mount.
 * @param dataHome - absolute XDG user data directory.
 * @param image - absolute path to the launched AppImage.
 * @param resources - mounted Electron resources directory containing the brand PNG.
 */
export async function installLinuxAppImageEntry(dataHome: string, image: string, resources: string): Promise<void> {
  if (!isAbsolute(image) || /[\r\n\0]/u.test(image)) throw new Error('Invalid AppImage path for desktop registration')
  const entry = join(dataHome, 'applications', 'deepseek-harness.desktop')
  const previous = await readFile(entry, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined
    throw error
  })
  if (previous !== undefined && !previous.split('\n').includes(owned)) return
  // Exec quoting is decoded after desktop-entry string escaping.
  const executable = image.replace(/["$`\\]/gu, '\\$&').replaceAll('\\', '\\\\').replaceAll('%', '%%')
  const template = await readFile(join(resources, '..', 'deepseek-harness.desktop'), 'utf8')
  if (!/^Exec=.+$/mu.test(template)) throw new Error('AppImage desktop entry is missing Exec')
  const iconPath = join(dataHome, 'pixmaps/deepseek-harness.png')
  const iconValue = iconPath.replaceAll('\\', '\\\\').replaceAll('\n', '\\n').replaceAll('\r', '\\r').replaceAll('\t', '\\t')
  const content = template.replace(/^Icon=.+$/mu, () => `Icon=${iconValue}`).replace(/^Exec=.+$/mu, () => `Exec="${executable}" %u\n${owned}`)
  await writeFileAtomic(iconPath, await readFile(join(resources, 'icon.png')), { mode: 0o644 })
  if (previous !== content) await writeFileAtomic(entry, content, { mode: 0o644 })
}
