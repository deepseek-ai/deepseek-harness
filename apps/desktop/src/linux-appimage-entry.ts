/** Per-user freedesktop integration for a directly launched AppImage. */
import { scrubbedParentEnv } from '@deepseek-ai/dsh-subprocess'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { access, lstat, mkdir, readFile, readlink, rename, symlink, unlink } from 'node:fs/promises'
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
    await promisify(execFile)('update-desktop-database', [directory], { env: scrubbedParentEnv(), timeout: 10_000 })
  },
): Promise<void> {
  const launch = await updateLaunch(dataHome, image)
  const entry = join(dataHome, 'applications', 'deepseek-harness.desktop')
  const info = await lstat(entry).catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined
    throw error
  })
  if (info && !info.isFile()) return
  const previous = info ? await readFile(entry, 'utf8') : undefined
  if (previous !== undefined && !previous.split('\n').includes(owned)) return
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
  await writeFileAtomic(iconPath, await readFile(join(resources, 'icon.png')), { mode: 0o644 })
  if (previous !== content) await writeFileAtomic(entry, content, { mode: 0o644 })
  await refresh(dirname(entry))
}

async function updateLaunch(dataHome: string, image: string): Promise<string> {
  if (!isAbsolute(image) || /[\r\n\0]/u.test(image)) {
    throw /* plain-error: The AppImage runtime supplies an absolute executable path representable in Exec. */ new TypeError('Invalid AppImage path for desktop registration')
  }
  const launch = join(dataHome, 'deepseek-harness', 'launch')
  if (!isAbsolute(dataHome) || /[\r\n\0]/u.test(dataHome)) {
    throw /* plain-error: The desktop entry requires an absolute, single-line executable path. */ new TypeError('Invalid XDG data path for desktop registration')
  }
  await mkdir(dirname(launch), { recursive: true })
  try {
    await symlink(image, launch)
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error
    // The app owns this link even after a partial install. readlink rejects regular files.
    if (await readlink(launch) !== image) {
      const temporary = `${launch}.${randomUUID()}`
      await symlink(image, temporary)
      try { await rename(temporary, launch) } catch (renameError) { await unlink(temporary); throw renameError }
    }
  }
  return launch
}

/**
 * Adopt a same-build move only after the original path disappears. The updater reads APPIMAGE
 * again at install time, even when the download finished before the move.
 * @param dataHome - Private launcher data root.
 * @param version - Full build version of the running instance.
 * @param data - Untrusted second-instance payload.
 * @param environment - Main process environment shared with the updater and command worker.
 */
export async function adoptMovedAppImage(dataHome: string, version: string, data: unknown, environment: NodeJS.ProcessEnv): Promise<void> {
  const current = environment.APPIMAGE
  if (!current || !isAbsolute(current) || !data || typeof data !== 'object'
    || !('appVersion' in data) || data.appVersion !== version || !('appImagePath' in data)) return
  const image = data.appImagePath
  if (typeof image !== 'string' || image === current || !isAbsolute(image) || /[\r\n\0]/u.test(image)) return
  try {
    await lstat(current)
    return
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  if (!(await lstat(image)).isFile()) return
  await access(image, constants.X_OK)
  await updateLaunch(dataHome, image)
  environment.APPIMAGE = image
}
