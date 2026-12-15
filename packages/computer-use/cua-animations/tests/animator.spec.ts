/** The animator process class over scripted managed processes. */
import { dirname, join } from 'node:path'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { afterEach, expect, test, vi } from 'vitest'
import { Animator, animatorExecutable, type AnimatorMessage } from '../src/animator.ts'
import { processes } from './process.ts'

const cleanup: (() => void | Promise<void>)[] = []
afterEach(async () => {
  vi.useRealTimers()
  for (const close of cleanup.splice(0).reverse()) await close()
})

const clear: AnimatorMessage = { method: 'clear', owner: 'session' }
/** How an instruction rejects when its animator exits or is stopped before answering it. */
const exited = { code: 'CUA_ANIMATOR_EXITED' }
const executable = join('package', 'native', 'bin', 'dsh-cua-animator')

function fixture(...behavior: Parameters<typeof processes>) {
  const p = processes(...behavior)
  const report = vi.fn<(error: unknown) => void>()
  const animator = new Animator(p, executable, 250, report)
  cleanup.push(() => { p.close() }, () => animator.dispose())
  return { p, animator, report }
}

test('the executable is named for the platform and architecture, and a packaged Desktop runs the unpacked copy', () => {
  expect(animatorExecutable(join('root', 'package'), 'win32', 'x64'))
    .toBe(join(process.cwd(), 'root', 'package', 'native', 'bin', 'win32-x64', 'dsh-cua-animator.exe'))
  expect(animatorExecutable(join('root', 'package'), 'darwin', 'arm64'))
    .toBe(join(process.cwd(), 'root', 'package', 'native', 'bin', 'darwin-arm64', 'dsh-cua-animator'))
  expect(animatorExecutable(join('Resources', 'app.asar', 'node_modules', 'package'), 'darwin', 'arm64'))
    .toBe(join(process.cwd(), 'Resources', 'app.asar.unpacked', 'node_modules', 'package', 'native', 'bin', 'darwin-arm64', 'dsh-cua-animator'))
})

test('instructions sent together start one animator, and each settles with its own answer', async () => {
  const { p, animator } = fixture()
  expect(animator.running).toBe(false)
  const point = animator.request({ method: 'point', owner: 'session', window: '7',
    pointer: { x: 1, y: 2, gesture: { kind: 'click', count: 2, holdMs: 0 } }, timeoutMs: 500 })
  const settle = animator.request({ method: 'settle', owner: 'session', window: '7' })
  const process = await p.animator(0)
  expect(await process.at(1)).toEqual({ id: 2, method: 'settle', owner: 'session', window: '7' })
  expect(process.received[0]).toEqual({ id: 1, method: 'point', owner: 'session', window: '7',
    pointer: { x: 1, y: 2, gesture: { kind: 'click', count: 2, holdMs: 0 } }, timeoutMs: 500 })
  expect(p.specs).toEqual([{ argv: [executable], cwd: dirname(executable), graceMs: 250,
    stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' } }])
  expect(animator.running).toBe(true)
  process.answer(2, 'The window identifier is invalid.')
  await expect(settle).rejects.toMatchObject({ code: 'CUA_ANIMATOR_FAILED', message: 'The window identifier is invalid.' })
  // An answer that no instruction waits for changes nothing.
  process.answer(99)
  process.answer(1)
  await expect(point).resolves.toBeUndefined()
})

test('an animator that exits rejects what it left unanswered, and the next instruction starts another', async () => {
  const { p, animator, report } = fixture()
  const unanswered = animator.request(clear)
  const first = await p.animator(0)
  await first.at(0)
  first.exit.resolve({ exitCode: 0, signal: null })
  await expect(unanswered).rejects.toMatchObject(exited)
  expect(animator.running).toBe(false)
  // A write that reaches the exited process fails without an unhandled error.
  first.stdin.emit('error', new Error('write EPIPE'))
  const again = animator.request(clear)
  const second = await p.animator(1)
  second.answer((await second.at(0)).id)
  await again
  expect(p.spawn).toHaveBeenCalledTimes(2)
  expect(report).not.toHaveBeenCalled()
})

test('an animator that exits unsuccessfully on its own is reported with its error output', async () => {
  const { p, animator, report } = fixture()
  const unanswered = expect(animator.request(clear)).rejects.toMatchObject(exited)
  const process = await p.animator(0)
  process.stderr.write('device lost')
  process.exit.resolve({ exitCode: 1, signal: null })
  await unanswered
  expect(report).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    code: 'CUA_ANIMATOR_EXITED', message: 'The animator exited (1, null): device lost' }))
  expect(report.mock.calls[0]![0]).toBeInstanceOf(HarnessError)

  const failure = new Error('spawn dsh-cua-animator ENOENT')
  const missing = expect(animator.request(clear)).rejects.toMatchObject(exited)
  ;(await p.animator(1)).exit.reject(failure)
  await missing
  expect(report).toHaveBeenLastCalledWith(failure)
})

test('native warnings are framed, filtered and deduplicated independently for each animator', async () => {
  const { p, animator, report } = fixture()
  const first = animator.request(clear)
  const process = await p.animator(0)
  process.stderr.write('unrelated output\nNATIVE_TRACKING_HOOK: ' + 'x'.repeat(70_000))
  process.stderr.write('\nNATIVE_TRACKING_SUB')
  expect(report).not.toHaveBeenCalled()
  const subscribe = 'NATIVE_TRACKING_SUBSCRIBE: SkyLight event=804 status=-1'
  process.stderr.write('SCRIBE: SkyLight event=804 status=-1\r\n' + subscribe + '\nCUA border: Metal lighting unavailable.\n')
  expect(report.mock.calls.map(([error]) => error)).toMatchObject([
    { code: 'CUA_ANIMATOR_DIAGNOSTIC', message: subscribe },
    { code: 'CUA_ANIMATOR_DIAGNOSTIC', message: 'CUA border: Metal lighting unavailable.' },
  ])
  process.answer(1)
  await first
  process.exit.resolve({ exitCode: 0, signal: null })
  await vi.waitFor(() => { expect(animator.running).toBe(false) })
  const second = animator.request(clear)
  const restarted = await p.animator(1)
  restarted.stderr.write(subscribe + '\n')
  expect(report).toHaveBeenCalledTimes(3)
  restarted.answer(2)
  await second
})

test('a screenshot exclusion warning is reported once and leaves feedback requests running', async () => {
  const { p, animator, report } = fixture()
  const message = 'NATIVE_FEEDBACK_CAPTURE: SkyLight screenshot selection exclusion failed status=-50'
  const first = animator.request({ method: 'settle', owner: 'session', window: '7' })
  const process = await p.animator(0)
  await process.at(0)
  process.stderr.write(message + '\n')
  process.answer(1)
  await first
  const second = animator.request({ method: 'settle', owner: 'session', window: '8' })
  await process.at(1)
  process.stderr.write(message + '\n')
  process.answer(2)
  await second
  expect(report).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code: 'CUA_ANIMATOR_DIAGNOSTIC', message }))
})

test('an unexpected exit retains the last 64 KiB across stderr chunks, including an unfinished line', async () => {
  const { p, animator, report } = fixture()
  const pending = expect(animator.request(clear)).rejects.toMatchObject(exited)
  const process = await p.animator(0)
  process.stderr.write('x'.repeat(70_000))
  process.stderr.write('lost')
  process.exit.resolve({ exitCode: 1, signal: null })
  await pending
  expect(report).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    code: 'CUA_ANIMATOR_EXITED', message: 'The animator exited (1, null): ' + 'x'.repeat(65_532) + 'lost',
  }))
})

test('an answer may arrive in pieces and end with a carriage return before its line feed', async () => {
  const { p, animator } = fixture()
  const first = animator.request(clear)
  const second = animator.request(clear)
  const process = await p.animator(0)
  await process.at(1)
  process.stdout.write('{"id":1}\r\n{"id"')
  await first
  process.stdout.write(':')
  process.stdout.write('2}\n')
  await second
})

test('an unreadable answer stops the animator, which rejects every unanswered instruction', async () => {
  const { p, animator, report } = fixture()
  const unanswered = animator.request(clear)
  const process = await p.animator(0)
  await process.at(0)
  // Both unreadable lines arrive together; the animator is stopped once.
  process.stdout.write('not an answer\n{"id":"1"}\n')
  await expect(unanswered).rejects.toMatchObject(exited)
  await vi.waitFor(() => { expect(process.waitForExit).toHaveBeenCalledOnce() })
  expect(process.terminate).toHaveBeenCalledOnce()
  expect(process.stdin.destroyed).toBe(true)
  expect(animator.running).toBe(false)
  // The exit that follows a stop is expected.
  expect(report).not.toHaveBeenCalled()
})

test('an animator that leaves a pointer instruction unanswered for twice its limit is stopped', async () => {
  vi.useFakeTimers()
  const { p, animator } = fixture()
  const overdue = expect(animator.request({ method: 'point', owner: 'session', window: '7',
    pointer: { x: 1, y: 2, gesture: { kind: 'move' } }, timeoutMs: 20 })).rejects.toMatchObject(exited)
  const unanswered = expect(animator.request(clear)).rejects.toMatchObject(exited)
  const { terminate } = p.animators[0]!
  await vi.advanceTimersByTimeAsync(39)
  expect(terminate).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  await Promise.all([overdue, unanswered])
  expect(terminate).toHaveBeenCalledOnce()
})

test('a start that fails rejects its instruction, and the next instruction starts again', async () => {
  const refused = new Error('spawn EACCES')
  let failing = true
  const { p, animator } = fixture(() => { if (failing) throw refused })
  await expect(animator.request(clear)).rejects.toBe(refused)
  expect(animator.running).toBe(false)
  failing = false
  const again = animator.request(clear)
  const process = await p.animator(0)
  process.answer((await process.at(0)).id)
  await again
  expect(p.spawn).toHaveBeenCalledTimes(2)
})

test('disposal stops the animator, waits for its exit and rejects later instructions', async () => {
  const idle = fixture()
  await idle.animator.dispose()
  expect(idle.p.spawn).not.toHaveBeenCalled()

  const { p, animator } = fixture()
  const unanswered = animator.request(clear)
  const process = await p.animator(0)
  const exit: PromiseWithResolvers<boolean> = Promise.withResolvers()
  process.waitForExit.mockReturnValueOnce(exit.promise)
  let disposed = false
  const disposing = animator.dispose().then(() => { disposed = true })
  await expect(unanswered).rejects.toMatchObject(exited)
  expect(process.terminate).toHaveBeenCalledOnce()
  // A second disposal joins the stop in progress.
  const again = animator.dispose()
  await vi.waitFor(() => { expect(process.waitForExit).toHaveBeenCalledOnce() })
  expect(disposed).toBe(false)
  exit.resolve(true)
  await Promise.all([disposing, again])
  expect(process.terminate).toHaveBeenCalledOnce()
  await expect(animator.request(clear)).rejects.toMatchObject({ name: 'AbortError' })
  expect(p.spawn).toHaveBeenCalledOnce()
})

test('a stop that cannot confirm the exit is reported', async () => {
  const { p, animator, report } = fixture()
  const unanswered = expect(animator.request(clear)).rejects.toMatchObject(exited)
  const failure = new Error('The process tree did not exit')
  ;(await p.animator(0)).waitForExit.mockRejectedValueOnce(failure)
  await animator.dispose()
  await unanswered
  expect(report).toHaveBeenCalledExactlyOnceWith(failure)
})
