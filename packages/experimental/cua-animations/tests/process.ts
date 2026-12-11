/** Scripted managed processes: the test plays each animator on the other end of its standard streams. */
import { PassThrough } from 'node:stream'
import type { SubprocessHandle, SubprocessOutcome, SubprocessRuntime, SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'
import { expect, vi } from 'vitest'

/** One instruction as the animator reads it. */
export type Instruction = Record<string, unknown> & { id: number }

/** One animator process. It exits when the test settles `exit` or the Host terminates it. */
export class ScriptedAnimator {
  /** Instructions in arrival order. */
  readonly received: Instruction[] = []
  readonly exit: PromiseWithResolvers<SubprocessOutcome> = Promise.withResolvers()
  readonly stdin = new PassThrough()
  readonly stdout = new PassThrough()
  readonly terminate = vi.fn(() => { this.exit.resolve({ exitCode: null, signal: 'SIGTERM' }) })
  readonly waitForExit = vi.fn(() => Promise.resolve(true))
  readonly handle: SubprocessHandle = {
    stdin: this.stdin, stdout: this.stdout, stderr: undefined, control: undefined,
    collected: { stderr: { readFrom: () => ({ text: 'device lost', nextOffset: 11, lossy: false }) } },
    done: this.exit.promise, terminate: this.terminate, waitForExit: this.waitForExit,
  }

  constructor() {
    let partial = ''
    this.stdin.setEncoding('utf8').on('data', (chunk: string) => {
      const lines = (partial + chunk).split('\n')
      partial = lines.pop()!
      for (const line of lines) this.received.push(JSON.parse(line) as Instruction)
    })
  }

  /** The instruction at `index`, once it has arrived. */
  async at(index: number): Promise<Instruction> {
    await vi.waitFor(() => { expect(this.received.length).toBeGreaterThan(index) })
    return this.received[index]!
  }

  /** Answer instruction `id`, with a failure when `error` is given. */
  answer(id: number, error?: string): void { this.stdout.write(JSON.stringify({ id, error }) + '\n') }
}

/**
 * A process owner whose every spawn runs `start` and returns the scripted animator it is given; the default
 * succeeds.
 */
export function processes(start: (animator: ScriptedAnimator) => void = () => {}) {
  const animators: ScriptedAnimator[] = []
  const specs: SubprocessSpawnSpec[] = []
  const spawn = vi.fn<SubprocessRuntime['spawn']>((spec) => {
    specs.push(spec)
    const animator = new ScriptedAnimator()
    start(animator)
    animators.push(animator)
    return animator.handle
  })
  return {
    animators, specs, spawn,
    /** The animator of spawn `index`, once it has started. */
    async animator(index: number): Promise<ScriptedAnimator> {
      await vi.waitFor(() => { expect(animators.length).toBeGreaterThan(index) })
      return animators[index]!
    },
    /** End every process that a test left running. */
    close(): void { for (const animator of animators) animator.exit.resolve({ exitCode: 0, signal: null }) },
  }
}
