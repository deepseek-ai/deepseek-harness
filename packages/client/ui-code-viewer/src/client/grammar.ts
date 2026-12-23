/**
 * Grammar choice of the code viewer. The editor calls {@link grammarFor} for the source it opens, and the package
 * build (`tsdown.config.ts`) calls it under Node for each code-highlight suffix to decide which
 * `@codemirror/language-data` grammars to bundle; this module therefore imports only modules that Node can load.
 */
import { LanguageDescription } from '@codemirror/language'
import { languages } from '@codemirror/language-data'

/** Resolve the CodeMirror language name for a path and code-language hint. */
function languageName(path: string, hint: string): string {
  // CodeMirror separates JSX/TSX from JS/TS and lists zsh as a Shell alias rather than an extension.
  if (hint === 'typescript' && /\.tsx$/iu.test(path)) return 'tsx'
  if (hint === 'javascript' && /\.jsx$/iu.test(path)) return 'jsx'
  if (hint === 'shellscript') return 'shell'
  return hint
}

/**
 * Find the grammar that highlights a code viewer document: TSX/JSX for `.tsx`/`.jsx` paths under JS/TS hints, the
 * grammar that the language id names, otherwise the first grammar whose filename pattern or extension matches the path
 * as given, then lowercased.
 * @param path - path of the file, or an empty string when absent.
 * @param hint - the id that `languageForPath` returns for `path`, or an empty string.
 * @param candidates - grammar descriptions to search; defaults to all `@codemirror/language-data` entries for build-time discovery.
 * @returns the grammar, or null for a diff, whose lines the editor decorates itself, and for a source no candidate grammar matches.
 */
export function grammarFor(
  path: string,
  hint: string,
  candidates: readonly LanguageDescription[] = languages,
): LanguageDescription | null {
  if (hint === 'diff') return null
  return LanguageDescription.matchLanguageName(candidates, languageName(path, hint), false)
    ?? LanguageDescription.matchFilename(candidates, path)
    ?? LanguageDescription.matchFilename(candidates, path.toLowerCase())
}
