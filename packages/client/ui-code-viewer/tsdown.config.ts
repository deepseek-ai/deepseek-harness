import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Rolldown, type UserConfig } from 'tsdown'
import { clientBundle } from '../tsdown.client.ts'

const unusedGrammar = '\0dsh-unused-grammar'

/**
 * Dynamic-import specifiers of the `@codemirror/language-data` grammars that the editor never loads. Only files with a
 * code-highlight suffix open in the editor, which picks their grammar with `grammarFor` from `src/client/grammar.ts`;
 * `file.<suffix>` stands for every such file, because the language-data filename patterns match no file whose suffix
 * the language name leaves unresolved. A specifier is unused when every `import()` of it in the language-data module
 * lies in the loader of a grammar that no suffix selects, so an import in a helper that several loaders call, such as
 * the one of the SQL dialects, stays.
 * @param fromSource - whether the bundle consumes source files. Artifact builds load the compiled `grammarFor` and the
 * compiled `dsh-util-code-language` table from the Host build. Node keeps the loaded modules for the life of the
 * process, so a watch build reads a change to them only after it restarts.
 * @returns the specifiers whose import the build replaces with a module that throws.
 */
async function unusedGrammars(fromSource: boolean): Promise<ReadonlySet<string>> {
  const { languages } = await import('@codemirror/language-data')
  let codeLanguage: typeof import('@deepseek-ai/dsh-util-code-language')
  if (fromSource) {
    codeLanguage = await import('@deepseek-ai/dsh-util-code-language/src/index.ts')
  } else {
    codeLanguage = await import('@deepseek-ai/dsh-util-code-language')
  }
  const grammarModule = join(import.meta.dirname, fromSource ? 'src/client/grammar.ts' : 'lib/types/client/grammar.js')
  const { grammarFor } = await import(pathToFileURL(grammarModule).href) as typeof import('./src/client/grammar.ts')
  const { CODE_HIGHLIGHT_EXTENSIONS, languageForPath } = codeLanguage
  const selected = new Set(CODE_HIGHLIGHT_EXTENSIONS.map((extension) => {
    const path = `file.${extension}`
    return grammarFor(path, languageForPath(path) ?? '')
  }))
  if (!languages.some(language => selected.has(language))) {
    throw new Error('tsdown: no code-highlight suffix selects a @codemirror/language-data grammar')
  }
  const imports = (code: string): string[] => [...code.matchAll(/import\(["']([^"']+)["']\)/gu)].map(match => match[1]!)
  const source = readFileSync(fileURLToPath(import.meta.resolve('@codemirror/language-data')), 'utf8')
  const remaining = new Map<string, number>()
  for (const specifier of imports(source)) remaining.set(specifier, (remaining.get(specifier) ?? 0) + 1)
  for (const language of languages) {
    if (selected.has(language)) continue
    // language-data keeps each loader on its description; the loader's source names the grammar module it imports.
    for (const specifier of imports(String(Reflect.get(language, 'loadFunc')))) {
      remaining.set(specifier, (remaining.get(specifier) ?? 0) - 1)
    }
  }
  return new Set([...remaining].filter(([, count]) => count === 0).map(([specifier]) => specifier))
}

/** Remove the named plugin, which must not run in a nested build. */
function withoutPlugin(option: UserConfig['plugins'], name: string): UserConfig['plugins'] {
  if (Array.isArray(option)) return option.map(item => withoutPlugin(item, name))
  return option !== null && typeof option === 'object' && 'name' in option && option.name === name ? null : option
}

/** Keep CodeMirror and the grammars that code-highlight suffixes select in one lazy module with one state identity. */
function codeEditor(config: UserConfig, onLicenses: (banner: string) => void): NonNullable<UserConfig['plugins']> {
  const sourceEntry = join(import.meta.dirname, 'src/client/editor.ts')
  const compiledEntry = join(import.meta.dirname, 'lib/types/client/editor.js')
  return [{
    name: 'dsh-code-editor',
    load: {
      order: 'pre',
      async handler(id) {
        if (id !== sourceEntry && id !== compiledEntry) return null
        const parent = this
        const unused = await unusedGrammars(id === sourceEntry)
        const source = await Rolldown.rolldown({
          ...config.inputOptions,
          input: id,
          platform: 'browser',
          external: config.deps?.neverBundle,
          transform: { define: config.define },
          plugins: [{
            // Replace each grammar that no code-highlight suffix selects, so it stays out of the chunk.
            name: 'dsh-code-editor-grammars',
            resolveId(specifier, importer, options) {
              if (options.kind !== 'dynamic-import' || importer === undefined
                || !/[\\/]@codemirror[\\/]language-data[\\/]/u.test(importer)) return null
              return unused.has(specifier) ? { id: unusedGrammar } : null
            },
            load(moduleId) {
              return moduleId === unusedGrammar ? 'throw new Error("ui-code-viewer: this grammar is not bundled")' : null
            },
          }, withoutPlugin(config.plugins, 'dsh-client-style-factory'), {
            name: 'dsh-code-editor-dependencies',
            async resolveId(specifier, importer) {
              // Keep embedded dependencies visible to the outer license analysis.
              if (importer !== undefined && !specifier.startsWith('.') && !specifier.startsWith('\0')) {
                await parent.resolve(specifier, importer)
              }
              return null
            },
          }],
        })
        try {
          const result = await source.generate({ format: 'esm', codeSplitting: false, sourcemap: true, file: id })
          const chunk = result.output[0]
          if (chunk?.type !== 'chunk') throw new Error('Code editor did not emit a JavaScript chunk')
          const roots = new Set(Object.keys(chunk.modules).flatMap((path) => {
            const match = /^(.*\/node_modules\/(?:@[^/]+\/)?[^/]+)\//u.exec(path.replaceAll('\\', '/'))
            return match === null ? [] : [match[1]!]
          }))
          const notices = new Set([...roots].sort().map((root) => {
            const path = join(root, 'LICENSE')
            parent.addWatchFile(path)
            return readFileSync(path, 'utf8').trimEnd()
          }))
          onLicenses(['//! Bundled code editor license notices',
            ...[...notices].join('\n\n').split('\n').map(line => `// ${line}`)].join('\n'))
          for (const path of await source.watchFiles) this.addWatchFile(path)
          return { code: chunk.code, map: chunk.map }
        } finally { await source.close() }
      },
    },
  }]
}

export default (options: Parameters<ReturnType<typeof clientBundle>>[0]): UserConfig[] => {
  let sourceLicenses = ''
  const bundle = clientBundle(import.meta.dirname, ['lib/types/index.js'], {
    clientBanner: (fileName) => {
      if (fileName.endsWith('client.editor.js')) return sourceLicenses
      return undefined
    },
  })
  return bundle(options).map(config =>
    config.name?.endsWith('/client') === true ? {
      ...config,
      plugins: [config.plugins, codeEditor(config, (banner) => { sourceLicenses = banner })],
    } : config,
  )
}
