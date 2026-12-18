/**
 * Grammar choice of the code preview. The editor calls {@link grammarFor} for the file it opens, and the package build
 * (`tsdown.config.ts`) calls it under Node for each code-highlight suffix to decide which `@codemirror/language-data`
 * grammars to bundle; this module therefore imports only modules that Node can load.
 */
import { LanguageDescription } from '@codemirror/language'
import { languages } from '@codemirror/language-data'

/** Resolve the CodeMirror language name for a path and code-language hint. */
function languageName(path: string, hint: string): string {
  // CodeMirror separates JSX/TSX from JS/TS and lists zsh as a Shell alias rather than an extension.
  if (/\.tsx$/iu.test(path)) return 'tsx'
  if (/\.jsx$/iu.test(path)) return 'jsx'
  if (hint === 'shellscript') return 'shell'
  return hint
}

/**
 * Find the grammar that highlights a code preview file: TSX/JSX for `.tsx`/`.jsx` paths, the grammar that the file's
 * language id names, otherwise the first grammar whose filename pattern or extension matches the path as given, then
 * lowercased.
 * @param path - path of the file.
 * @param hint - language id that `languageForPath` returns for `path`, or an empty string when it returns none.
 * @returns the grammar, or null for a diff, whose lines the editor decorates itself, and for a file no grammar matches.
 */
export function grammarFor(path: string, hint: string): LanguageDescription | null {
  if (hint === 'diff') return null
  return LanguageDescription.matchLanguageName(languages, languageName(path, hint), false)
    ?? LanguageDescription.matchFilename(languages, path)
    ?? LanguageDescription.matchFilename(languages, path.toLowerCase())
}
