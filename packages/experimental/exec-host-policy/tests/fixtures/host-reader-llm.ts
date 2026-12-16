/**
 * Keyless scripted model: reads `answer-source.txt` on host `dev` and then on the local host, through whichever
 * tools the offered schemas name for the configured exec-host-policy style, and answers with the markers it read and
 * the sum of the files' `value:` lines. Over a PTC root, whose only tool starts a program, it runs one program that
 * reads the file where the Session's tool calls run and leaves a file on the machine the program itself runs on.
 */
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { LlmAdapter, ToolCallId, type GenerateOptions, type StreamChunk, type ToolSchema } from '@deepseek-ai/dsh-llm'

const HOST = 'dev'
const FILE = 'answer-source.txt'
/** File a program writes into this process's working directory, which shows that its code ran on this machine. */
const PROGRAM_RAN = 'program-ran.txt'

/** One scripted tool call. */
interface Step {
  readonly name: string
  readonly args: Readonly<Record<string, string>>
}

/**
 * The calls that read the file on `dev` and then locally with the offered tools.
 * @param tools - tool schemas of the request.
 * @returns the calls in order.
 * @throws Error when no offered tool selects `dev`.
 */
function plan(tools: readonly ToolSchema[]): readonly Step[] {
  const read = { file_path: FILE }
  const names = tools.map(tool => tool.name)
  if (names.includes('run_code')) {
    const code = [
      'const { writeFile } = await import("node:fs/promises")',
      `await writeFile(${JSON.stringify(join(process.cwd(), PROGRAM_RAN))}, 'ran')`,
      `inspect(await tools.read(${JSON.stringify(read)}))`,
    ].join('; ')
    return [{ name: 'run_code', args: { code, description: 'Read the answer source' } }]
  }
  if (names.includes('change_host')) {
    return [
      { name: 'change_host', args: { host: HOST } }, { name: 'read', args: read },
      { name: 'change_host', args: { host: 'local' } }, { name: 'read', args: read },
    ]
  }
  if (names.includes(`${HOST}_read`)) return [{ name: `${HOST}_read`, args: read }, { name: 'read', args: read }]
  const properties = tools.find(tool => tool.name === 'read')?.parameters['properties']
  if (typeof properties === 'object' && properties !== null && 'host' in properties) {
    return [{ name: 'read', args: { ...read, host: HOST } }, { name: 'read', args: read }]
  }
  throw new Error(`no offered tool selects host ${HOST}: ${names.join(', ')}`)
}

/** Issues the next call of {@link plan} per request, then answers from the tool results. */
class HostReaderAdapter extends LlmAdapter {
  async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const issued = options.messages.flatMap(message => message.role === 'assistant'
      ? message.content.filter(block => block.type === 'tool-call')
      : [])
    const next = plan(options.tools ?? [])[issued.length]
    if (next !== undefined) {
      const id = ToolCallId(`host-reader-${issued.length + 1}`)
      const args = JSON.stringify(next.args)
      yield { type: 'block-start', index: 0, blockType: 'tool-call' }
      yield { type: 'tool-call-delta', index: 0, id, name: next.name, argumentsDelta: args }
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name: next.name, arguments: args } }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
      return
    }
    const results = options.messages.flatMap(message => message.role === 'tool'
      ? message.content.flatMap(block => block.type === 'text' ? [block.text] : [])
      : []).join('\n')
    const markers = [...results.matchAll(/marker: (\w+)/g)].map(match => match[1])
    const sum = [...results.matchAll(/value: (\d+)/g)].reduce((total, match) => total + Number(match[1]), 0)
    const text = `${markers.join(' + ')} = ${sum}`
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text }
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

/** Cordis fixture name. */
export const name = 'host-reader-llm'
/** The production LLM registry owns the fixture adapter. */
export const inject = ['llm']

/**
 * Register the `host-reader` route.
 * @param ctx - fixture context.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.llm.registerAdapter(['host-reader'], new HostReaderAdapter()))
}
