/**
 * PTC mode codegen: the pure projection from registered tool schemas to the TypeScript SDK
 * text the model programs against (the `tools:sdk` prompt section). Sibling of
 * `json-schema.ts` — `projectToolSchema()` (native function calling) and this module (the generated
 * `tools.<name>` SDK API) are two projections of the same definitions.
 * @module @deepseek-ai/dsh-tool-registry-ptc/src/ts-types
 */

import { isDeepStrictEqual } from 'node:util'
import type { ToolSchema } from '@deepseek-ai/dsh-llm'
import type { PtcProgramFormat } from '@deepseek-ai/dsh-ptc-runtime'
import { assertSupportedJsonSchema, projectToolSchema } from '@deepseek-ai/dsh-tools'
import type { JsonSchemaNode, JsonSchemaScalar, ToolDefinition } from '@deepseek-ai/dsh-tools'
import { ESCALATION_SCHEMA_FIELDS } from '@deepseek-ai/dsh-sandbox'
/** Internal PTC mode projection: the model-facing schema plus the canonical output schema. */
export interface ToolSdkSchema extends Readonly<ToolSchema> {
  /** Validated canonical value returned by the tool binding. */
  readonly output: JsonSchemaNode
}

/** ASCII identifiers accepted for bare keys and SDK type names. */
const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/

/** Render an object key: bare when it is a valid identifier, quoted otherwise (every name stays reachable, no aliasing). */
function renderKey(name: string): string {
  return IDENTIFIER.test(name) ? name : JSON.stringify(name)
}

/** One `indent`-deep line prefix (two spaces per level). */
function pad(indent: number): string {
  return '  '.repeat(indent)
}

/** Collapse whitespace runs into single spaces and trim outer whitespace. */
function collapseProse(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

/** A one-line JSDoc block for a schema `description`, or no lines when there is none. */
function docLines(description: unknown, indent: number): string[] {
  if (typeof description !== 'string' || description.length === 0) return []
  // Collapse prose to stable one-line docs and escape comment closers so a
  // schema description cannot terminate generated JSDoc.
  const collapsed = collapseProse(description)
  return [`${pad(indent)}/** ${collapsed.replaceAll('*/', String.raw`*\/`)} */`]
}

/** Render one scalar already validated by the unified schema boundary. */
function renderScalar(value: JsonSchemaScalar): string {
  return JSON.stringify(value)
}

/** Render a validated scalar `const`/`enum`, falling back to the broad type. */
function renderConstrainedScalar(node: Record<string, unknown>, type: string): string {
  const broad = type === 'integer' ? 'number' : type
  if (Object.hasOwn(node, 'const')) return renderScalar(node.const as JsonSchemaScalar)
  if (Object.hasOwn(node, 'enum')) {
    return (node.enum as JsonSchemaScalar[]).map(renderScalar).join(' | ')
  }
  return broad
}

/** A composable type document that can be flattened without recursive string concatenation. */
interface TypeDocument {
  readonly parts: readonly (string | TypeDocument)[]
  readonly containsUnionOrIntersection: boolean
  /** Complete members of a named union's object variant, including optionality and documentation. */
  readonly fields?: ReadonlySet<string>
}

/** Build one document from captured parts while retaining the legacy array-parenthesization test. */
function typeDocumentFrom(parts: readonly (string | TypeDocument)[]): TypeDocument {
  return {
    parts,
    containsUnionOrIntersection: parts.some(part => typeof part === 'string'
      ? part.includes('|') || part.includes('&')
      : part.containsUnionOrIntersection),
  }
}

/** Build a small document without an intermediate array at each call site. */
function typeDocument(...parts: (string | TypeDocument)[]): TypeDocument {
  return typeDocumentFrom(parts)
}

/** Flatten a nested document with an explicit work stack. */
function flattenTypeDocument(document: TypeDocument): string {
  const chunks: string[] = []
  const tasks: (string | TypeDocument)[] = [document]
  for (let task = tasks.pop(); task !== undefined; task = tasks.pop()) {
    if (typeof task === 'string') {
      chunks.push(task)
      continue
    }
    for (let index = task.parts.length - 1; index >= 0; index--) {
      const part = task.parts[index]
      /* v8 ignore next -- the loop is bounded by the captured part count. */
      if (part !== undefined) tasks.push(part)
    }
  }
  return chunks.join('')
}

/** Factor only identical members. Every branch must retain a nonempty object of its own. */
function unionBody(branches: readonly TypeDocument[]): string {
  const variants = branches.map(branch => branch.fields ?? new Set<string>())
  const shared = new Set(variants[0])
  for (const field of shared) {
    if (!variants.every(variant => variant.has(field))) shared.delete(field)
  }
  if (shared.size === 0 || variants.some(variant => variant.size === shared.size)) {
    return branches.map(flattenTypeDocument).join(' | ')
  }
  const alternatives = variants.map((variant) => {
    const fields = [...variant].filter(field => !shared.has(field))
    return `{${fields.join('')}\n}`
  })
  return `{${[...shared].join('')}\n} & (${alternatives.join(' | ')})`
}

/** A title suggests a name only. Separate definitions can use it for different results. */
function declareUnion(aliases: Map<string, string>, title: string, branches: readonly TypeDocument[]): TypeDocument {
  const body = unionBody(branches)
  const base = `Sdk${title}`
  let name = base
  for (let suffix = 2; aliases.has(name) && aliases.get(name) !== body; suffix++) name = `${base}${suffix}`
  aliases.set(name, body)
  return typeDocument(name)
}

/** One explicit call frame for stack-safe schema-to-TypeScript rendering. */
interface SchemaRenderFrame {
  readonly node: JsonSchemaNode
  readonly indent: number
  phase: 'start' | 'children'
  kind?: 'oneOf' | 'array' | 'object'
  unionTitle?: string
  children: { node: JsonSchemaNode; indent: number }[]
  childIndex: number
  childDocuments: TypeDocument[]
  entries: [string, JsonSchemaNode][]
}

/** Initialize one schema-render frame with empty aggregation state. */
function schemaRenderFrame(node: JsonSchemaNode, indent: number): SchemaRenderFrame {
  return { node, indent, phase: 'start', children: [], childIndex: 0, childDocuments: [], entries: [] }
}

/** Render an already asserted schema to a composable document. */
function renderSupportedSchema(schema: JsonSchemaNode, indent: number, aliases?: Map<string, string>): TypeDocument {
  const frames: SchemaRenderFrame[] = [schemaRenderFrame(schema, indent)]
  let rootDocument: TypeDocument | undefined
  const finish = (document: TypeDocument): void => {
    frames.pop()
    const parent = frames.at(-1)
    if (parent === undefined) rootDocument = document
    else parent.childDocuments.push(document)
  }

  while (frames.length > 0) {
    const frame = frames.at(-1)
    /* v8 ignore next -- the loop condition guarantees a current frame. */
    if (frame === undefined) break
    if (frame.phase === 'children') {
      if (frame.childIndex < frame.children.length) {
        const child = frame.children[frame.childIndex]
        /* v8 ignore next -- childIndex is bounded by children.length. */
        if (child === undefined) throw new Error('missing schema render child')
        frame.childIndex++
        frames.push(schemaRenderFrame(child.node, child.indent))
        continue
      }
      if (frame.kind === 'oneOf') {
        if (aliases && frame.unionTitle !== undefined) {
          finish(declareUnion(aliases, frame.unionTitle, frame.childDocuments))
          continue
        }
        const parts: (string | TypeDocument)[] = []
        for (let index = 0; index < frame.childDocuments.length; index++) {
          if (index > 0) parts.push(' | ')
          const child = frame.childDocuments[index]
          /* v8 ignore next -- child documents correspond one-to-one with children. */
          if (child !== undefined) parts.push(child)
        }
        finish(typeDocumentFrom(parts))
        continue
      }
      if (frame.kind === 'array') {
        const child = frame.childDocuments[0]
        /* v8 ignore next -- array frames always schedule exactly one child. */
        if (child === undefined) throw new Error('missing array item type')
        finish(child.containsUnionOrIntersection
          ? typeDocument('(', child, ')[]')
          : typeDocument(child, '[]'))
        continue
      }

      const required = new Set(frame.node.required)
      const parts: (string | TypeDocument)[] = ['{']
      const fields = frames.at(-2)?.unionTitle === undefined ? undefined : new Set<string>()
      for (let index = 0; index < frame.entries.length; index++) {
        const entry = frame.entries[index]
        const child = frame.childDocuments[index]
        /* v8 ignore next -- object entries and child documents have the same length. */
        if (entry === undefined || child === undefined) throw new Error('missing object property type')
        const [name, prop] = entry
        let prefix = '\n'
        for (const line of docLines(prop.description, frame.indent + 1)) prefix += `${line}\n`
        prefix += `${pad(frame.indent + 1)}${renderKey(name)}${required.has(name) ? '' : '?'}: `
        parts.push(prefix, child, ';')
        fields?.add(`${prefix}${flattenTypeDocument(child)};`)
      }
      parts.push('\n', `${pad(frame.indent)}}`)
      const document = typeDocumentFrom(parts)
      finish(fields === undefined ? document : { ...document, fields })
      continue
    }

    const node = frame.node
    if (node.oneOf !== undefined) {
      frame.kind = 'oneOf'
      if (aliases && node.title !== undefined && IDENTIFIER.test(node.title)) frame.unionTitle = node.title
      const branchIndent = frame.unionTitle === undefined ? frame.indent : 0
      frame.children = Array.from(node.oneOf, child => ({ node: child, indent: branchIndent }))
      frame.childIndex = 0
      frame.childDocuments = []
      frame.phase = 'children'
      continue
    }
    if (node.type === undefined) {
      finish(typeDocument('JsonValue'))
      continue
    }
    switch (node.type) {
      case 'string':
      case 'number':
      case 'integer':
      case 'boolean':
      case 'null':
        finish(typeDocument(renderConstrainedScalar(node as Record<string, unknown>, node.type)))
        break
      case 'array':
        if (node.items === undefined) {
          finish(typeDocument('JsonValue[]'))
        } else {
          frame.kind = 'array'
          frame.children = [{ node: node.items, indent: frame.indent }]
          frame.childIndex = 0
          frame.childDocuments = []
          frame.phase = 'children'
        }
        break
      case 'object': {
        const open = node.additionalProperties !== false
        const entries = Object.entries(node.properties ?? {})
        if (entries.length === 0) {
          finish(typeDocument(open ? 'Record<string, JsonValue>' : 'Record<string, never>'))
        } else {
          frame.kind = 'object'
          frame.entries = entries
          frame.children = entries.map(([, child]) => ({ node: child, indent: frame.indent + 1 }))
          frame.childIndex = 0
          frame.childDocuments = []
          frame.phase = 'children'
        }
        break
      }
      /* v8 ignore next -- assertSupportedJsonSchema narrowed this closed type union. */
      default:
        finish(typeDocument('unknown'))
    }
  }

  /* v8 ignore next -- every root frame produces one document. */
  return rootDocument ?? typeDocument('unknown')
}

/**
 * Map one enforced JSON-Schema node to a TypeScript type literal. Supports
 * every unified schema construct and returns `unknown` for malformed or
 * unsupported inputs without throwing.
 * @param schema - the JSON-Schema node (any shape; hostile inputs degrade).
 * @param indent - the indentation level for nested object members.
 * @returns the TS type text (multi-line for objects with properties).
 */
export function jsonSchemaToTs(schema: unknown, indent = 0): string {
  return renderType(schema, indent)
}

/** Only SDK outputs supply an alias table. Standalone types and parameters stay self-contained. */
function renderType(schema: unknown, indent: number, aliases?: Map<string, string>): string {
  try {
    assertSupportedJsonSchema(schema)
    return flattenTypeDocument(renderSupportedSchema(schema, indent, aliases))
  } catch {
    return 'unknown'
  }
}

// FIXME: Derive program return types from tool-declared adaptations, together with the binding adapter in ptc.ts.
function renderSdkOutput(schema: ToolSdkSchema, aliases: Map<string, string>): string {
  if (schema.name === 'read_image') return 'Image'
  const value = renderType(schema.output, 0, aliases)
  if (schema.name === 'cua') return `Image | ${value}`
  return value
}

/** Render the argument and call instructions for the selected execution syntax. */
function renderSdkInstructions(programFormat: PtcProgramFormat): string {
  const programDescription = programFormat === 'function-body'
    ? 'the body of an async TypeScript function (erasable syntax only — no `enum` or namespaces; type annotations are advisory, the code runs type-stripped)'
    : 'the program to execute'
  return `## Writing code for run_code

\`run_code\` takes two required arguments: \`code\`, ${programDescription}, and \`description\`, a short summary of what the program does. The declarations below are SDK bindings for this program. A declaration does not make its name a directly callable tool; only names supplied as separate tool schemas may be called directly.`
}

/** Render tool execution and output instructions for the selected execution syntax. */
function renderSdkProgramInstructions(): string {
  return `Inside the program:

- Call tools as \`await tools.name(args)\` — quoted access for exotic names: \`tools["my-tool"](args)\`. Every call resolves to its declared value, which may be an Image. Tool arguments must be lossless JSON.
- A FAILED tool call rejects with \`ToolCallError\`, whose \`toolName\` identifies the failed tool and whose \`message\` is human-readable — \`try/catch\` it to handle and continue.
- Independent read-only calls MAY overlap under \`Promise.all\` (safe calls run concurrently; mutating calls run alone, in submission order). Sequence dependent work with \`await\`.
- Show selected values and images with \`inspect(...values)\`; every other intermediate result stays out of the conversation, so extract just what you need.
- Inspecting a tool result directly shows the text that tool call returns; for example, \`inspect(await tools.read({ file_path: 'README.md' }))\` prints its line-numbered content.

Program-only SDK bindings:`
}

/** Whether one string schema accepts the literal used by the bash example. */
function acceptsExampleString(schema: JsonSchemaNode | undefined, value: string): boolean {
  return schema?.type === 'string'
    && (schema.const === undefined || schema.const === value)
    && (schema.enum === undefined || schema.enum.includes(value))
}

/** Render the bash example only when its literal arguments satisfy the current parameter schema. */
function renderBashExample(schemas: ToolSdkSchema[]): string {
  const bash = schemas.find(schema => schema.name === 'bash')
  if (bash === undefined) return ''
  const parameters = bash.parameters as JsonSchemaNode
  if (parameters.type !== 'object') return ''
  const required = parameters.required ?? []
  if (required.some(name => name !== 'command' && name !== 'description')) return ''
  if (!acceptsExampleString(parameters.properties?.command, 'pwd')) return ''
  const needsDescription = required.includes('description')
  if (needsDescription && !acceptsExampleString(parameters.properties?.description, 'Show current directory')) return ''
  const description = needsDescription ? "description: 'Show current directory', " : ''
  const program = `inspect(await tools.bash({ ${description}command: 'pwd' }))`
  return ` When no separate \`bash\` schema is supplied, invoke a declared \`bash\` binding inside \`run_code\`:\n\n\`run_code({ code: "${program}", description: "Show current directory" })\``
}

/**
 * Strip per-call sandbox escalation parameters from an inner PTC tool's object schema
 * when both `sandbox_permissions` and `justification` match the canonical
 * `@deepseek-ai/dsh-sandbox` escalation fields, leaving unrelated tool parameters untouched.
 * @param parameters - Projected tool parameter schema.
 * @returns Schema copy without the canonical `sandbox_permissions` and `justification` properties.
 */
export function omitSandboxParameters(parameters: Record<string, unknown>): Record<string, unknown> {
  const raw: unknown = parameters
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return parameters
  const properties = parameters.properties
  if (parameters.type !== 'object' || typeof properties !== 'object' || properties === null || Array.isArray(properties)) {
    return parameters
  }
  const propRecord = properties as Record<string, unknown>
  const matches = Object.values(ESCALATION_SCHEMA_FIELDS).some(expected =>
    isDeepStrictEqual(propRecord.sandbox_permissions, expected.sandbox_permissions)
    && isDeepStrictEqual(propRecord.justification, expected.justification),
  )
  if (!matches) return parameters
  const nextProperties = { ...propRecord }
  delete nextProperties.sandbox_permissions
  delete nextProperties.justification
  const nextRequired = Array.isArray(parameters.required)
    ? (parameters.required as string[]).filter(name => name !== 'sandbox_permissions' && name !== 'justification')
    : undefined
  const next: Record<string, unknown> = { ...parameters, properties: nextProperties }
  if (nextRequired !== undefined && nextRequired.length > 0) next.required = nextRequired
  else delete next.required
  return next
}

/**
 * Project one tool definition for PTC SDK rendering or runtime binding dispatch,
 * omitting canonical per-call escalation parameters when the PTC runtime confines execution.
 * @param definition - Registered tool definition.
 * @param detach - Whether to deep-clone projected parameter schemas for runtime dispatch.
 * @param confine - Whether the active PTC runtime supports sandbox confinement.
 * @returns Projected schema with canonical escalation fields removed when confined.
 */
export function projectBindingSchema(definition: ToolDefinition, detach: boolean, confine: boolean): ToolSchema {
  const schema = projectToolSchema(definition, detach)
  if (!confine) return schema
  return { ...schema, parameters: omitSandboxParameters(schema.parameters) }
}

/**
 * Render the full `tools:sdk` prompt section: the fixed usage instructions,
 * shared runtime declarations, titled output unions, and one per-tool section
 * with its description and `tools.<name>` signature.
 * Deterministic — tools are emitted in lexicographic name order, so an
 * unchanged tool set produces byte-identical text across assemblies. The sort
 * is not a total order on byte-equal names, so two schemas sharing a name
 * would render in argument order; the caller's visible-capability map is keyed
 * by name, so the input never carries a duplicate.
 * @param schemas - the tool schemas to declare (the caller excludes
 *   `run_code` itself).
 * @param programFormat - Runtime syntax selecting function-body, REPL, or Script instructions and examples.
 * @returns the complete section text.
 */
export function renderToolsSdk(schemas: readonly ToolSdkSchema[], programFormat: PtcProgramFormat = 'function-body'): string {
  const sorted = [...schemas].sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
  const aliases = new Map<string, string>()
  const preamble = [
    'type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue }',
    'declare class Image { private constructor(); readonly attachmentId: string; readonly path: string; readonly width: number; readonly height: number; }',
    'declare function inspect(...values: unknown[]): void;',
    ['declare class ToolCallError extends Error {', '  readonly name: "ToolCallError";', '  readonly toolName: string;', '}'].join('\n'),
  ]
  const toolSections = sorted.map((schema) => {
    const binding = IDENTIFIER.test(schema.name)
      ? `tools.${schema.name}`
      : `tools[${JSON.stringify(schema.name)}]`
    const params = jsonSchemaToTs(schema.parameters, 0)
    const output = renderSdkOutput(schema, aliases)
    const signature = `\`\`\`ts\n${binding}: (args: ${params}) => Promise<${output}>\n\`\`\``
    const heading = `Available \`run_code\` tool \`${collapseProse(schema.name).replaceAll('`', '\\`')}\`:`
    const description = collapseProse(schema.description).replace(/^(?:#|```)/, '\\$&')
    return description.length > 0
      ? `${heading}\n\n${description}\n${signature}`
      : `${heading}\n${signature}`
  })
  const instructions = renderSdkInstructions(programFormat)
  const programInstructions = renderSdkProgramInstructions()
  for (const [name, body] of aliases) preamble.push(`type ${name} = ${body}`)
  const blocks = [`\`\`\`ts\n${preamble.join('\n\n')}\n\`\`\``, ...toolSections]
  return `${instructions}${renderBashExample(sorted)}\n\n${programInstructions}\n\n${blocks.join('\n\n')}`
}
