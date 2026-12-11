/** Per-user freedesktop integration for a directly launched AppImage. */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, readlink, rename, symlink, unlink } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'

const owned = 'X-DeepSeek-Harness-Managed=true'

/**
 * Point the per-user launch symlink at the running AppImage and refresh GIO's list of URI handlers.
 * @param dataHome - absolute XDG user data directory.
 * @param image - absolute path to the launched AppImage.
 * @param resources - mounted Electron resources directory containing the brand PNG.
 * @param refresh - rebuild the standard MIME index for this applications directory.
 */
export async function installLinuxAppImageEntry(dataHome: string, image: string, resources: string,
  refresh: (directory: string) => Promise<void> = async (directory) => {
    await promisify(execFile)('update-desktop-database', [directory], { timeout: 10_000 })
  },
): Promise<void> {
  await installEntry(dataHome, image, resources)
  // Existing installations may already have the correct entry but no MIME index.
  await refresh(join(dataHome, 'applications'))
}

async function installEntry(dataHome: string, image: string, resources: string): Promise<void> {
  if (!isAbsolute(image) || /[\r\n\0]/u.test(image)) {
    throw /* plain-error: The AppImage runtime supplies an absolute executable path representable in Exec. */ new TypeError('Invalid AppImage path for desktop registration')
  }
  const entry = join(dataHome, 'applications', 'deepseek-harness.desktop')
  const previous = await readFile(entry, 'utf8').catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined
    throw error
  })
  if (previous !== undefined && !previous.split('\n').includes(owned)) return
  // Exec quoting is decoded after desktop-entry string escaping.
  const launch = join(dataHome, 'deepseek-harness', 'launch')
  if (!isAbsolute(dataHome) || /[\r\n\0]/u.test(dataHome)) {
    throw /* plain-error: The desktop entry requires an absolute, single-line executable path. */ new TypeError('Invalid XDG data path for desktop registration')
  }
  const executable = launch.replace(/["$`\\]/gu, '\\$&').replaceAll('\\', '\\\\').replaceAll('%', '%%')
  const execLine = `Exec=/usr/bin/env -- "${executable}" %u`
  const template = await readFile(join(resources, '..', 'deepseek-harness.desktop'), 'utf8')
  if (!/^Exec=.+$/mu.test(template)) {
    throw /* plain-error: The packaged desktop template must declare its Exec command. */ new Error('AppImage desktop entry is missing Exec')
  }
  const iconPath = join(dataHome, 'pixmaps/deepseek-harness.png')
  const iconValue = iconPath.replaceAll('\\', '\\\\').replaceAll('\n', '\\n').replaceAll('\r', '\\r').replaceAll('\t', '\\t')
  // GIO resolves the first Exec token before expanding %% in launcher paths.
  const content = template.replace(/^Icon=.+$/mu, () => `Icon=${iconValue}`).replace(/^Exec=.+$/mu, () => `${execLine}\n${owned}`)
  await mkdir(dirname(launch), { recursive: true })
  try {
    await symlink(image, launch)
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error
    // readlink rejects regular files. Only replace a link referenced by our managed entry.
    if (await readlink(launch) !== image) {
      if (!previous?.split('\n').includes(execLine)) {
        throw /* plain-error: Preserve an existing launcher not referenced by the managed desktop entry. */ new Error('Linux desktop launch path already in use')
      }
      const temporary = `${launch}.${randomUUID()}`
      await symlink(image, temporary)
      try { await rename(temporary, launch) } catch (renameError) { await unlink(temporary); throw renameError }
    }
  }
  await writeFileAtomic(iconPath, await readFile(join(resources, 'icon.png')), { mode: 0o644 })
  if (previous !== content) await writeFileAtomic(entry, content, { mode: 0o644 })
}
