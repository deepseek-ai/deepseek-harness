/**
 * Explicit lazy grammar and diff-decoration loaders of the code viewer, keyed by the canonical language ids from
 * `dsh-util-code-language` (plus `tsx` and `jsx` for JSX-flavored TypeScript and JavaScript suffixes). Each dynamic
 * `import()` compiles to a `require.async` chunk so parsers stay out of the editor chunk until a matching file opens,
 * and {@link lazyGrammar} reuses the resolved `Extension` across mounts while clearing failed loads so retries recover.
 */
import type { Extension } from '@codemirror/state'
import { StreamLanguage } from '@codemirror/language'
import { languageForPath } from '@deepseek-ai/dsh-client-ui-primitives/client'

/**
 * Memoize an async extension factory so repeated opens reuse one `Language` / `StreamLanguage` instance (preventing
 * `@codemirror/language` `docID` table growth), while discarding a rejected promise so a later open can retry.
 * @param load - factory importing and constructing the CodeMirror extension.
 * @returns cached async loader.
 */
export function lazyGrammar(load: () => Promise<Extension>): () => Promise<Extension> {
  let pending: Promise<Extension> | undefined
  return () => {
    pending ??= load().catch((error: unknown) => {
      pending = undefined
      throw error
    })
    return pending
  }
}

const cppGrammar = lazyGrammar(async () => (await import('@codemirror/lang-cpp')).cpp().language)
const verilogGrammar = lazyGrammar(async () => StreamLanguage.define((await import('@codemirror/legacy-modes/mode/verilog')).verilog))

/** Lazy extension loaders keyed by canonical language id (plus `tsx` and `jsx`). */
export const LAZY_GRAMMARS = new Map<string, () => Promise<Extension>>([
  ['diff', lazyGrammar(async () => (await import('./diff.ts')).diffExtensions)],
  ['typescript', lazyGrammar(async () => (await import('@codemirror/lang-javascript')).javascript({ typescript: true }).language)],
  ['tsx', lazyGrammar(async () => (await import('@codemirror/lang-javascript')).javascript({ jsx: true, typescript: true }).language)],
  ['javascript', lazyGrammar(async () => (await import('@codemirror/lang-javascript')).javascript().language)],
  ['jsx', lazyGrammar(async () => (await import('@codemirror/lang-javascript')).javascript({ jsx: true }).language)],
  ['shellscript', lazyGrammar(async () => StreamLanguage.define((await import('@codemirror/legacy-modes/mode/shell')).shell))],
  ['json', lazyGrammar(async () => (await import('@codemirror/lang-json')).json().language)],
  ['python', lazyGrammar(async () => (await import('@codemirror/lang-python')).python().language)],
  ['ruby', lazyGrammar(async () => StreamLanguage.define((await import('@codemirror/legacy-modes/mode/ruby')).ruby))],
  ['go', lazyGrammar(async () => (await import('@codemirror/lang-go')).go().language)],
  ['rust', lazyGrammar(async () => (await import('@codemirror/lang-rust')).rust().language)],
  ['java', lazyGrammar(async () => (await import('@codemirror/lang-java')).java().language)],
  ['c', cppGrammar],
  ['cpp', cppGrammar],
  ['csharp', lazyGrammar(async () => StreamLanguage.define((await import('@codemirror/legacy-modes/mode/clike')).csharp))],
  ['kotlin', lazyGrammar(async () => StreamLanguage.define((await import('@codemirror/legacy-modes/mode/clike')).kotlin))],
  ['swift', lazyGrammar(async () => StreamLanguage.define((await import('@codemirror/legacy-modes/mode/swift')).swift))],
  ['php', lazyGrammar(async () => (await import('@codemirror/lang-php')).php().language)],
  ['yaml', lazyGrammar(async () => (await import('@codemirror/lang-yaml')).yaml().language)],
  ['toml', lazyGrammar(async () => StreamLanguage.define((await import('@codemirror/legacy-modes/mode/toml')).toml))],
  ['ini', lazyGrammar(async () => StreamLanguage.define((await import('@codemirror/legacy-modes/mode/properties')).properties))],
  ['http', lazyGrammar(async () => StreamLanguage.define((await import('@codemirror/legacy-modes/mode/http')).http))],
  ['markdown', lazyGrammar(async () => (await import('@codemirror/lang-markdown')).markdown().language)],
  ['latex', lazyGrammar(async () => StreamLanguage.define((await import('@codemirror/legacy-modes/mode/stex')).stex))],
  ['html', lazyGrammar(async () => (await import('@codemirror/lang-html')).html().language)],
  ['css', lazyGrammar(async () => (await import('@codemirror/lang-css')).css().language)],
  ['scss', lazyGrammar(async () => (await import('@codemirror/lang-sass')).sass().language)],
  ['less', lazyGrammar(async () => (await import('@codemirror/lang-less')).less().language)],
  ['sql', lazyGrammar(async () => {
    const mod = await import('@codemirror/lang-sql')
    return mod.sql({ dialect: mod.StandardSQL }).language
  })],
  ['xml', lazyGrammar(async () => (await import('@codemirror/lang-xml')).xml().language)],
  ['lua', lazyGrammar(async () => StreamLanguage.define((await import('@codemirror/legacy-modes/mode/lua')).lua))],
  ['powershell', lazyGrammar(async () => StreamLanguage.define((await import('@codemirror/legacy-modes/mode/powershell')).powerShell))],
  ['r', lazyGrammar(async () => StreamLanguage.define((await import('@codemirror/legacy-modes/mode/r')).r))],
  ['julia', lazyGrammar(async () => StreamLanguage.define((await import('@codemirror/legacy-modes/mode/julia')).julia))],
  ['dart', lazyGrammar(async () => StreamLanguage.define((await import('@codemirror/legacy-modes/mode/clike')).dart))],
  ['scala', lazyGrammar(async () => StreamLanguage.define((await import('@codemirror/legacy-modes/mode/clike')).scala))],
  ['clojure', lazyGrammar(async () => StreamLanguage.define((await import('@codemirror/legacy-modes/mode/clojure')).clojure))],
  ['erlang', lazyGrammar(async () => StreamLanguage.define((await import('@codemirror/legacy-modes/mode/erlang')).erlang))],
  ['haskell', lazyGrammar(async () => StreamLanguage.define((await import('@codemirror/legacy-modes/mode/haskell')).haskell))],
  ['fsharp', lazyGrammar(async () => StreamLanguage.define((await import('@codemirror/legacy-modes/mode/mllike')).fSharp))],
  ['vb', lazyGrammar(async () => StreamLanguage.define((await import('@codemirror/legacy-modes/mode/vb')).vb))],
  ['perl', lazyGrammar(async () => StreamLanguage.define((await import('@codemirror/legacy-modes/mode/perl')).perl))],
  ['verilog', verilogGrammar],
  ['system-verilog', verilogGrammar],
  ['proto', lazyGrammar(async () => StreamLanguage.define((await import('@codemirror/legacy-modes/mode/protobuf')).protobuf))],
  ['vue', lazyGrammar(async () => (await import('@codemirror/lang-vue')).vue().language)],
  ['cmake', lazyGrammar(async () => StreamLanguage.define((await import('@codemirror/legacy-modes/mode/cmake')).cmake))],
  ['groovy', lazyGrammar(async () => StreamLanguage.define((await import('@codemirror/legacy-modes/mode/groovy')).groovy))],
])

/**
 * Resolve the lazy grammar or diff-decoration loader for an optional file path.
 * @param path - file path, or `undefined` / empty when absent.
 * @returns the lazy extension loader, or `undefined` when no bundled CodeMirror grammar matches `path`.
 */
export function grammarForPath(path: string | undefined): (() => Promise<Extension>) | undefined {
  if (path === undefined || path === '') return undefined
  const hint = languageForPath(path)
  if (hint === undefined) return undefined
  let id = hint
  if (hint === 'typescript' && /\.tsx$/iu.test(path)) id = 'tsx'
  else if (hint === 'javascript' && /\.jsx$/iu.test(path)) id = 'jsx'
  return LAZY_GRAMMARS.get(id)
}
