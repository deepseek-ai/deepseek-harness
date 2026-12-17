/**
 * Grammar choice of the code preview. The editor calls {@link grammarFor} for the file it opens, and the package build
 * (`tsdown.config.ts`) calls it under Node for each code-highlight suffix to decide which `@codemirror/language-data`
 * grammars to bundle; this module therefore imports only modules that Node can load.
 */
import { LanguageDescription } from '@codemirror/language'
import { languages } from '@codemirror/language-data'

/**
 * Find the grammar that highlights a code preview file: the grammar that the file's language id names, otherwise the
 * first grammar whose filename pattern or extension matches the path as given, then lowercased.
 * @param path - path of the file.
 * @param hint - language id that `languageForPath` returns for `path`, or an empty string when it returns none.
 * @returns the grammar, or null for a diff, whose lines the editor decorates itself, and for a file no grammar matches.
 */
export function grammarFor(path: string, hint: string): LanguageDescription | null {
  if (hint === 'diff') return null
  // CodeMirror lists zsh as a Shell alias, but not as a filename extension.
  return LanguageDescription.matchLanguageName(languages, hint === 'shellscript' ? 'shell' : hint, false)
    ?? LanguageDescription.matchFilename(languages, path)
    ?? LanguageDescription.matchFilename(languages, path.toLowerCase())
}
