import { describe, expect, it } from 'vitest'
import { jsonSchemaToTs, omitSandboxParameters, renderToolsSdk } from '@deepseek-ai/dsh-tool-registry-ptc/src/ts-types.ts'
import { ESCALATION_SCHEMA_FIELDS } from '@deepseek-ai/dsh-sandbox'
import type { ToolSdkSchema } from '@deepseek-ai/dsh-tool-registry-ptc/src/ts-types.ts'
import type { JsonSchemaNode } from '@deepseek-ai/dsh-tools/src/json-schema.ts'
import { parameterSchemaSpecToJsonSchema } from '@deepseek-ai/dsh-tools'

describe('jsonSchemaToTs', () => {
  it('maps every unified schema construct', () => {
    const cases: [unknown, string][] = [
      [{ type: 'string' }, 'string'],
      [{ type: 'number' }, 'number'],
      [{ type: 'integer' }, 'number'],
      [{ type: 'boolean' }, 'boolean'],
      [{ type: 'null' }, 'null'],
      [{ type: 'string', enum: ['a', 'b'] }, '"a" | "b"'],
      [{ type: 'number', enum: [1, 2] }, '1 | 2'],
      [{ type: 'integer', const: 2 }, '2'],
      [{ type: 'boolean', const: true }, 'true'],
      [{ type: 'null', const: null }, 'null'],
      [{ type: 'string', enum: ['a', 'b'], const: 'a' }, '"a"'],
      [{ oneOf: [{ type: 'string' }, { type: 'null' }] }, 'string | null'],
      [{ type: 'array', items: { type: 'number' } }, 'number[]'],
      [{ type: 'array', items: { type: 'string', enum: ['x', 'y'] } }, '("x" | "y")[]'],
      [{ type: 'array' }, 'JsonValue[]'],
      [{ type: 'object' }, 'Record<string, JsonValue>'],
      [{ type: 'object', additionalProperties: false }, 'Record<string, never>'],
      [{ type: 'object', properties: {} }, 'Record<string, JsonValue>'],
      [{ type: 'object', properties: {}, additionalProperties: false }, 'Record<string, never>'],
      [{
        type: 'object',
        additionalProperties: false,
        properties: { id: { type: 'integer' }, label: { type: 'string' }, 'x-header': { type: 'boolean' } },
        required: ['id'],
      }, ['{', '  id: number;', '  label?: string;', '  "x-header"?: boolean;', '}'].join('\n')],
      [{}, 'JsonValue'],
    ]
    for (const [schema, expected] of cases) {
      expect(jsonSchemaToTs(schema), JSON.stringify(schema)).toBe(expected)
    }
  })

  it('renders objects with required/optional keys, nested shapes, and per-property docs', () => {
    const schema = parameterSchemaSpecToJsonSchema({
      path: { type: 'string', required: true, description: 'Absolute file path' },
      limit: { type: 'number' },
      opts: {
        type: 'object',
        additionalProperties: true,
        properties: { deep: { type: 'boolean', required: true } },
      },
    })
    expect(jsonSchemaToTs(schema)).toBe([
      '{',
      '  /** Absolute file path */',
      '  path: string;',
      '  limit?: number;',
      '  opts?: {',
      '    deep: boolean;',
      '  };',
      '}',
    ].join('\n'))
  })

  it('is total: unsupported or hostile constructs degrade to unknown, never throw', () => {
    const cases: unknown[] = [
      undefined,
      null,
      42,
      'string-schema',
      { oneOf: [{ type: 'string' }] },
      { $ref: '#/defs/x' },
      { type: 'object', properties: 7 },
      { type: 'object', properties: { bad: { $ref: 'x' } } },
      { type: 'string', enum: [1, 2] },
      { type: 'string', enum: [] },
    ]
    for (const schema of cases) {
      expect(() => jsonSchemaToTs(schema), JSON.stringify(schema)).not.toThrow()
    }
    expect(jsonSchemaToTs({ oneOf: [] })).toBe('unknown')
    expect(jsonSchemaToTs({ type: 'object', properties: 7 })).toBe('unknown')
    expect(jsonSchemaToTs({ type: 'object', properties: { bad: { $ref: 'x' } }, required: ['bad'] })).toBe('unknown')
    expect(jsonSchemaToTs({ type: 'string', enum: [1, 2] })).toBe('unknown')
    expect(jsonSchemaToTs({ type: 'string', enum: [] })).toBe('unknown')
    expect(jsonSchemaToTs({ type: 'object', properties: { a: { type: 'string' } }, required: [7] })).toBe('unknown')
    expect(jsonSchemaToTs({ type: 'object', properties: { weird: 42 } })).toBe('unknown')
  })

  it('escapes a comment-closer inside a description so the generated JSDoc cannot end early', () => {
    const rendered = jsonSchemaToTs({
      type: 'object',
      properties: { glob: { type: 'string', description: 'a pattern like packages/*/tool-*/ over here' } },
    })
    expect(rendered).not.toContain('tool-*/ over')
    expect(rendered).toContain(String.raw`tool-*\/ over`)
  })

  it('renders deeply nested unions without using the JavaScript call stack', () => {
    const depth = 5_000
    let schema: unknown = { type: 'string' }
    for (let index = 0; index < depth; index++) schema = { oneOf: [schema, { type: 'null' }] }

    const rendered = jsonSchemaToTs(schema)

    expect(rendered.startsWith('string | null')).toBe(true)
    expect(rendered.length).toBe('string'.length + depth * ' | null'.length)
  })
})

describe('renderToolsSdk', () => {
  const bash: ToolSdkSchema = {
    name: 'bash',
    description: 'Run a shell command.',
    parameters: parameterSchemaSpecToJsonSchema({
      command: { type: 'string', required: true },
      description: { type: 'string', required: true },
    }) as unknown as Record<string, unknown>,
    output: {
      type: 'object',
      additionalProperties: false,
      properties: { exitCode: { type: 'integer' } },
      required: ['exitCode'],
    },
  }
  const exotic: ToolSdkSchema = {
    name: 'my-mcp.tool',
    description: 'Exotic name.',
    parameters: parameterSchemaSpecToJsonSchema({}) as unknown as Record<string, unknown>,
    output: { type: 'array', items: { type: 'string' } },
  }

  it('declares every tool in lexicographic order with quoted keys for exotic names', () => {
    const text = renderToolsSdk([exotic, bash])
    expect(text).toContain('declare class ToolCallError extends Error')
    expect(text).toContain('readonly toolName: string;')
    expect(text).toContain('readonly attachmentId: string;')
    expect(text).toContain('type JsonValue = null | boolean | number | string')
    expect(text).toContain('Available `run_code` tool `bash`:\n\nRun a shell command.\n```ts\ntools.bash: (args: {')
    expect(text).toContain('Available `run_code` tool `my-mcp.tool`:\n\nExotic name.\n```ts\ntools["my-mcp.tool"]: (args: Record<string, JsonValue>) => Promise<string[]>\n```')
    expect(text.indexOf('Available `run_code` tool `bash`:\n')).toBeLessThan(text.indexOf('Available `run_code` tool `my-mcp.tool`:\n'))
    expect(text).toContain('exitCode: number;')
    // The fixed instruction lines the model relies on.
    expect(text).toContain('and `description`, a short summary of what the program does')
    expect(text).toContain('rejects with `ToolCallError`')
    expect(text).toContain('MAY overlap under `Promise.all`')
    expect(text).toContain('lossless JSON')
  })

  it('declares Image results for read_image and image-or-value results for cua', () => {
    const tools: ToolSdkSchema[] = ['read_image', 'cua'].map(name => ({
      name, description: 'Image-producing tool.', parameters: {}, output: { type: 'string' },
    }))
    const text = renderToolsSdk(tools)
    expect(text).toContain('tools.read_image: (args: JsonValue) => Promise<Image>')
    expect(text).toContain('tools.cua: (args: JsonValue) => Promise<Image | string>')
  })

  it('shares only fields with the same type, optionality and documentation in every branch', () => {
    const event: JsonSchemaNode = {
      title: 'Event',
      oneOf: ['open', 'closed'].map(kind => ({
        type: 'object',
        properties: {
          kind: { type: 'string', const: kind },
          id: { type: 'integer' },
          label: { type: 'string', description: 'Event name' },
          note: { type: 'string', description: kind },
          time: { type: 'string' },
        },
        required: kind === 'open' ? ['kind', 'id'] : ['kind', 'id', 'time'],
      })),
    }
    const list: ToolSdkSchema = { ...exotic, output: { type: 'array', items: structuredClone(event) } }
    const one: ToolSdkSchema = { ...bash, output: event }
    const text = renderToolsSdk([list, one])
    expect(text).toContain([
      'type SdkEvent = {',
      '  id: number;',
      '  /** Event name */',
      '  label?: string;',
      '} & ({',
      '  kind: "open";',
      '  /** open */',
      '  note?: string;',
      '  time?: string;',
      '} | {',
      '  kind: "closed";',
      '  /** closed */',
      '  note?: string;',
      '  time: string;',
      '})',
    ].join('\n'))
    expect(text.match(/type SdkEvent =/g)).toHaveLength(1)
    expect(text).toContain('Promise<SdkEvent>')
    expect(text).toContain('Promise<SdkEvent[]>')
    expect(jsonSchemaToTs(event)).not.toContain('SdkEvent')
  })

  it('keeps conflicting titles distinct and ignores unsafe titles and input annotations', () => {
    const choice: JsonSchemaNode = { title: 'Promise', oneOf: [{ type: 'number' }, { type: 'null' }] }
    const other: JsonSchemaNode = { title: 'Promise', oneOf: [{ type: 'string' }, { type: 'null' }] }
    const tools: ToolSdkSchema[] = [
      { ...exotic, output: other },
      { ...bash, output: choice },
      { name: 'third', description: '', parameters: { ...other, title: 'Input' }, output: { ...choice, title: 'Bad\n# title' } },
    ]
    const text = renderToolsSdk(tools)
    expect(text).toBe(renderToolsSdk(tools.toReversed()))
    expect(text).toContain('type SdkPromise = number | null')
    expect(text).toContain('type SdkPromise2 = string | null')
    expect(text).toContain('Promise<SdkPromise>')
    expect(text).toContain('Promise<SdkPromise2>')
    expect(text).toContain('tools.third: (args: string | null) => Promise<number | null>')
    expect(text).not.toContain('Bad')
    expect(text).not.toContain('SdkInput')
  })

  it('keeps an entire branch when every one of its fields is shared', () => {
    const id: JsonSchemaNode = { type: 'string' }
    const output: JsonSchemaNode = {
      title: 'Entry',
      oneOf: [
        { type: 'object', properties: { id }, required: ['id'] },
        { type: 'object', properties: { id, count: { type: 'integer' } }, required: ['id', 'count'] },
      ],
    }
    expect(renderToolsSdk([{ ...bash, output }])).toContain(`type SdkEntry = ${jsonSchemaToTs(output)}`)
  })

  it('lists the program before its description', () => {
    const text = renderToolsSdk([bash])
    expect(text).toContain('`code`')
    expect(text).toContain('`description`')
    expect(text).toContain('two required arguments: `code`')
  })

  it('keeps generated bindings inside a run_code program', () => {
    const text = renderToolsSdk([bash])
    expect(text).toContain('A declaration does not make its name a directly callable tool')
    expect(text).toContain('only names supplied as separate tool schemas may be called directly')
    expect(text).toContain('`run_code({ code: "inspect(await tools.bash({ description: \'Show current directory\', command: \'pwd\' }))", description: "Show current directory" })`')
    expect(text).toContain('Program-only SDK bindings:')
    expect(text).not.toContain('The available tools:')
  })

  it('keeps REPL output syntax distinct from function bodies', () => {
    const text = renderToolsSdk([bash], 'repl')
    expect(text).toContain('run_code({ code: "inspect(await tools.bash(')
    expect(text).not.toContain('return await tools.bash(')
    expect(text).not.toContain('the body of an async TypeScript function')
    expect(text).not.toContain('Emit results with `return`')
  })

  it('only shows a bash example accepted by the declared binding', () => {
    expect(renderToolsSdk([exotic])).not.toContain('tools.bash(')

    const commandOnly = {
      ...bash,
      parameters: parameterSchemaSpecToJsonSchema({
        command: { type: 'string', required: true },
      }) as unknown as Record<string, unknown>,
    }
    expect(renderToolsSdk([commandOnly]))
      .toContain('tools.bash({ command: \'pwd\' })')

    const incompatible = {
      ...bash,
      parameters: parameterSchemaSpecToJsonSchema({
        command: { type: 'string', required: true },
        cwd: { type: 'string', required: true },
      }) as unknown as Record<string, unknown>,
    }
    expect(renderToolsSdk([incompatible])).not.toContain('tools.bash(')

    const parameters = (value: JsonSchemaNode): ToolSdkSchema => ({
      ...bash,
      parameters: value as Record<string, unknown>,
    })
    const rejected: JsonSchemaNode[] = [
      { type: 'string' },
      { type: 'object', properties: {} },
      { type: 'object', properties: { command: { type: 'number' } } },
      { type: 'object', properties: { command: { type: 'string', const: 'date' } } },
      { type: 'object', properties: { command: { type: 'string', enum: ['date'] } } },
      {
        type: 'object',
        properties: { command: { type: 'string' }, description: { type: 'number' } },
        required: ['command', 'description'],
      },
    ]
    for (const schema of rejected) expect(renderToolsSdk([parameters(schema)])).not.toContain('tools.bash(')

    const constrained = parameters({
      type: 'object',
      properties: { command: { type: 'string', const: 'pwd', enum: ['pwd'] } },
    })
    expect(renderToolsSdk([constrained])).toContain('tools.bash({ command: \'pwd\' })')
  })

  it('uses explicit inspection in function-body mode', () => {
    const text = renderToolsSdk([bash])
    expect(text).toContain('inspect(await tools.bash(')
    expect(text).toContain('- Show selected values and images with `inspect(...values)`; every other intermediate result stays out of the conversation, so extract just what you need.')
    expect(text).toContain('- Inspecting a tool result directly shows the text that tool call returns; for example, `inspect(await tools.read({ file_path: \'README.md\' }))` prints its line-numbered content.')
    expect(text).toContain('body of an async TypeScript function')
    expect(text).not.toContain('TypeScript REPL statements')
  })

  it('is deterministic: same tool set, byte-identical text regardless of input order', () => {
    expect(renderToolsSdk([bash, exotic])).toBe(renderToolsSdk([exotic, bash]))
    // Equal names sort stably (the comparator's equal arm).
    expect(renderToolsSdk([bash, bash])).toBe(renderToolsSdk([bash, bash]))
  })

  it('renders only the shared preamble for an empty tool set', () => {
    const text = renderToolsSdk([])
    expect(text).toContain('declare class ToolCallError extends Error')
    expect(text).toContain('Program-only SDK bindings:')
    expect(text).not.toContain('Available `run_code` tool')
    expect(text.slice(text.indexOf('Program-only SDK bindings:'))).not.toContain('tools.')
  })

  it('neutralizes Markdown heading and code-fence sequences in tool names and descriptions', () => {
    const tricky: ToolSdkSchema = {
      name: 'line1\n### injected`tick',
      description: '```ts\n# not a heading',
      parameters: { type: 'object', properties: {} },
      output: { type: 'string' },
    }
    const text = renderToolsSdk([tricky])
    expect(text).toContain('Available `run_code` tool `line1 ### injected\\`tick`:\n\n\\```ts # not a heading\n```ts')
    expect(text).not.toContain('\n### injected')
  })

  it('omits the description line when a tool description is empty or whitespace-only', () => {
    const noDesc: ToolSdkSchema = {
      name: 'ping',
      description: '   \n\t ',
      parameters: { type: 'object', properties: {} },
      output: { type: 'boolean' },
    }
    const text = renderToolsSdk([noDesc])
    expect(text).toContain('Available `run_code` tool `ping`:\n```ts\ntools.ping: (args: Record<string, JsonValue>) => Promise<boolean>\n```')
  })
})

describe('omitSandboxParameters', () => {
  it('strips canonical sandbox_permissions and justification from object properties and required', () => {
    const input = {
      type: 'object',
      additionalProperties: false,
      properties: {
        command: { type: 'string' },
        ...ESCALATION_SCHEMA_FIELDS.command,
      },
      required: ['command', 'sandbox_permissions', 'justification'],
    }
    expect(omitSandboxParameters(input)).toEqual({
      type: 'object',
      additionalProperties: false,
      properties: {
        command: { type: 'string' },
      },
      required: ['command'],
    })
  })

  it('removes required entirely when only canonical sandbox parameters were required and leaves non-matching schemas intact', () => {
    const onlySandboxRequired = {
      type: 'object',
      properties: {
        ...ESCALATION_SCHEMA_FIELDS.operation,
      },
      required: ['sandbox_permissions', 'justification'],
    }
    expect(omitSandboxParameters(onlySandboxRequired)).toEqual({
      type: 'object',
      properties: {},
    })

    const optionalOnly = {
      type: 'object',
      properties: {
        ...ESCALATION_SCHEMA_FIELDS.command,
      },
    }
    expect(omitSandboxParameters(optionalOnly)).toEqual({
      type: 'object',
      properties: {},
    })

    const externalSameName = {
      type: 'object',
      properties: {
        sandbox_permissions: { type: 'string', description: 'Custom third-party field' },
        justification: { type: 'string', description: 'Business justification' },
      },
      required: ['justification'],
    }
    expect(omitSandboxParameters(externalSameName)).toBe(externalSameName)

    const untouched = {
      type: 'object',
      properties: { command: { type: 'string' } },
      required: ['command'],
    }
    expect(omitSandboxParameters(untouched)).toBe(untouched)

    const nonObject = { type: 'string' }
    expect(omitSandboxParameters(nonObject)).toBe(nonObject)

    const nullProperties = { type: 'object', properties: null }
    expect(omitSandboxParameters(nullProperties)).toBe(nullProperties)

    const arrayProperties = { type: 'object', properties: [] }
    expect(omitSandboxParameters(arrayProperties)).toBe(arrayProperties)

    expect(omitSandboxParameters(null as never)).toBeNull()
  })
})
