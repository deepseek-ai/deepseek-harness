import { execFileSync, spawn } from 'node:child_process'
import { chmod, mkdir, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import extract from 'extract-zip'
import { isWindowsInstaller } from './artifact.mjs'

async function singleFile(directory, matches) {
  const files = (await readdir(directory)).filter(matches)
  if (files.length !== 1) throw new Error(`Expected one matching package entry; found ${files.join(', ')}`)
  return join(directory, files[0])
}

export async function prepareApplication(artifact, directory, onCleanup, stage) {
  if (process.platform === 'darwin') {
    const mount = join(directory, 'mount')
    stage('mount DMG')
    execFileSync('hdiutil', ['attach', '-readonly', '-nobrowse', '-mountpoint', mount, artifact])
    onCleanup('detach DMG', () => execFileSync('hdiutil', ['detach', mount]))
    stage('locate macOS executable')
    const app = await singleFile(mount, name => name.endsWith('.app'))
    const contents = join(app, 'Contents')
    const executable = execFileSync('plutil', ['-extract', 'CFBundleExecutable', 'raw', join(contents, 'Info.plist')], { encoding: 'utf8' }).trim()
    return { executable: join(contents, 'MacOS', executable), args: [] }
  }

  const unpacked = join(directory, 'package')
  stage('extract package archive')
  await extract(artifact, { dir: unpacked })
  if (process.platform === 'linux') {
    stage('prepare Linux AppImage')
    const documents = execFileSync('xdg-user-dir', ['DOCUMENTS'], { encoding: 'utf8' }).trim()
    if (!documents || documents === process.env.HOME) throw new Error('Enable the XDG Documents directory before running the smoke test')
    const executable = await singleFile(unpacked, name => name.endsWith('.AppImage'))
    await chmod(executable, 0o755)
    return { executable, args: ['--appimage-extract-and-run'] }
  }

  const installer = await singleFile(unpacked, isWindowsInstaller)
  const installed = join(directory, 'installed Desktop')
  stage('install Windows package')
  execFileSync(installer, ['/S', '/D=' + installed], { timeout: 180_000, windowsVerbatimArguments: true })
  const executable = await singleFile(installed, name => /\.exe$/i.test(name) && !/uninstall/i.test(name))
  return { executable, args: [] }
}

export async function launchApplication(app, directory, environment, onCleanup) {
  const profile = join(directory, 'profile')
  await mkdir(profile)
  const child = spawn(app.executable, [...app.args, '--remote-debugging-port=0', '--user-data-dir=' + profile, '--lang=en-US'], {
    cwd: directory, env: environment, stdio: ['ignore', 'ignore', 'pipe'], detached: process.platform !== 'win32',
  })
  const started = new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject) })
  await started
  const exited = new Promise(resolve => child.once('exit', resolve))
  onCleanup('stop Desktop process tree', async () => {
    if (child.exitCode === null && child.signalCode === null) {
      if (process.platform === 'win32') {
        try {
          execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { encoding: 'utf8' })
        } catch (error) {
          // taskkill can report a disappearing descendant while the owned process exits.
          const stopped = await Promise.race([exited.then(() => true), delay(3000, false, { ref: false })])
          if (!stopped) throw error
        }
      } else process.kill(-child.pid, 'SIGKILL')
    }
    await exited
  })
  const lines = createInterface({ input: child.stderr })
  try {
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Desktop did not open its debugging endpoint within 120 seconds')), 120_000)
      const stop = () => clearTimeout(timer)
      lines.on('line', line => {
        const match = /^DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[\w-]+)$/.exec(line.trim())
        if (match) { stop(); resolve(match[1]) }
      })
      child.once('exit', (code, signal) => {
        stop()
        reject(new Error(`Desktop exited: ${code ?? signal}`))
      })
    })
  } finally {
    lines.close()
    child.stderr.resume()
  }
}
