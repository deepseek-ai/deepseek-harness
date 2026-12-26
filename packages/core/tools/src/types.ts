/**
 * Durable tool-registry vocabulary shared with type-only consumers.
 *
 * @module @deepseek-ai/dsh-tools/types
 */

declare module '@deepseek-ai/dsh-llm/types' {
  interface MessageSourceMap {
    /** Tool availability changes supplied by the tool registry. */
    'tool-registry': { kind: 'tool-registry' }
  }
}

export {}
