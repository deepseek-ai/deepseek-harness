/** A user-installed CLI follows the same persistent AppImage link as the desktop entry. */
import { readlink } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { CommandInstallationError, type FileCommandInstallation } from './command-installation.ts'

/**
 * Build the user command without persisting an AppImage mount or consulting the terminal's XDG environment.
 * @param home - Home directory of the desktop user.
 * @param image - Running outer AppImage.
 * @param dataHome - XDG data directory at registration time.
 * @param operation - Inspection reports a missing registration, installation requires it, and removal ignores it.
 * @returns Locations and the Bash script for the command transaction.
 */
export async function linuxCommandOptions(home: string, image: string | undefined, dataHome: string | undefined,
  operation: string): Promise<FileCommandInstallation & { registrationMissing: boolean }> {
  const data = dataHome && isAbsolute(dataHome) ? dataHome : join(home, '.local', 'share')
  const launcher = join(data, 'deepseek-harness', 'launch')
  const target = operation === 'remove' ? image : await readlink(launcher).catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'EINVAL')) return undefined
    throw error
  })
  const registrationMissing = operation !== 'remove' && target === undefined
  if (operation === 'install' && registrationMissing) {
    throw new CommandInstallationError('ENOREGISTRATION', 'Missing desktop launch link.')
  }
  if (operation === 'install' && (!image || !isAbsolute(image) || target !== image)) {
    throw new CommandInstallationError('ESTALE', 'The desktop entry does not point to this AppImage.')
  }
  // A separate session keeps group signals from unmounting files while the CLI shuts down.
  // The CLI replaces Bash without changing PID. The kernel terminates the mount owner when that PID exits.
  const script = `#!/bin/bash
image='${launcher.replaceAll("'", "'\\''")}'
if [[ ! -x "$image" ]]; then
  echo 'dsh: AppImage unavailable. Launch DeepSeek Harness from its new location or repair the command.' >&2
  exit 127
fi
set +m
coproc { exec /usr/bin/setsid /usr/bin/setpriv --pdeathsig TERM -- "$image" --appimage-mount; }
if ! IFS= read -r -t 10 mount <&"$COPROC" || [[ "$mount" != /* || ! -x "$mount/resources/runtime/cli/bin/dsh" ]]; then
  echo 'dsh: Cannot mount the AppImage or find its CLI. Check FUSE and util-linux, then repair the command.' >&2
  exit 126
fi
exec "$mount/resources/runtime/cli/bin/dsh" "$@"
`
  return { destination: join(home, '.local', 'bin', 'dsh'), launcher, script, registrationMissing }
}
