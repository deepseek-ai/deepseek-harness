/** Build rule of the Web and Desktop browser shell: React is never a shell input. */

import type { Plugin } from 'vite'

/** `react` and `react-dom`, alone or with a subpath such as `react/jsx-runtime` or `react-dom/client`. */
const REACT_SPECIFIER = /^react(?:-dom)?(?:\/|$)/u

/**
 * Reject a build whose module graph imports `react` or `react-dom`, directly or through a dependency. The
 * `@deepseek-ai/dsh-client-ui-react` Client row supplies React to every plugin through the module table, so the
 * shell bundles no copy of it.
 * @returns Vite plugin for one bundle; the page build and `worker.plugins` each take their own instance.
 */
export function rejectShellReact(): Plugin {
  return {
    name: 'dsh-reject-shell-react',
    enforce: 'pre',
    resolveId(source, importer) {
      if (!REACT_SPECIFIER.test(source)) return null
      this.error(
        `web shell: ${importer ?? 'a build entry'} imports ${JSON.stringify(source)}. `
        + 'The @deepseek-ai/dsh-client-ui-react Client row supplies React through the module table, '
        + 'so the shell must not bundle react or react-dom; move the React code into a Client plugin package.',
      )
    },
  }
}
