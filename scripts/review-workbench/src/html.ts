/** Embed the renderer and data directly. PR strings are never interpreted as HTML. */
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { reportVersion, type Report, type Selection } from './types.ts'
import { lineRows } from './lines.ts'
import { buildFileTree } from './file-tree.ts'
import { workbench } from '../web/viewer.js'
import { formatDeclarations } from './signature.ts'

const lucide = dirname(createRequire(import.meta.url).resolve('lucide-static/package.json'))
const icons = [
  'git-pull-request',
  'circle-alert',
  'file-code',
  'folder',
  'folder-open',
  'file',
  'chevrons-down-up',
  'chevrons-up-down',
  'arrow-up-right',
  'layers',
  'chevron-right',
  'flask-conical',
  'search',
  'x',
  'code-xml',
  'braces',
  'blocks',
  'database',
  'repeat-2',
  'replace',
  'package',
  'settings',
  'files',
  'file-text',
  'git-branch',
  'archive',
  'book-open',
  'arrow-right',
]
function sprite() {
  const license = readFileSync(join(lucide, 'LICENSE'), 'utf8').replaceAll('--', '—')
  const symbols = icons
    .map((id) => {
      const svg = readFileSync(join(lucide, 'icons', id + '.svg'), 'utf8')
      return svg
        .slice(svg.indexOf('<svg'))
        .replace('<svg', `<symbol id="icon-${id}"`)
        .replace(/\b(?:width|height)="24"/g, '')
        .replace('</svg>', '</symbol>')
    })
    .join('')
  return `<!-- Lucide icons\n${license}\n--><svg aria-hidden="true" width="0" height="0" style="position:absolute">${symbols}</svg>`
}
/**
 * Embed escaped JSON, icons and the viewer without external resources.
 * @param selection - Requested PR or ordered stack.
 * @param reports - One comparison per selected layer.
 * @param withPreview - Add static markup before the interactive script. Defaults to interactive only.
 * @returns Standalone HTML document.
 */
export async function render(selection: Selection, reports: Report[], withPreview = false) {
  const css = readFileSync(new URL('../web/style.css', import.meta.url), 'utf8')
  const script = `(${workbench.toString()})(
    JSON.parse(document.getElementById('payload').textContent), false,
    (${lineRows.toString()}), (${buildFileTree.toString()})
  )`
  const { initial, repository, stack } = selection
  const payload = {
    formatVersion: reportVersion, initial, repository, ...(stack === undefined ? {} : { stack }),
    reports: await Promise.all(reports.map(formatDeclarations)),
  }
  const fallback = withPreview ? workbench(payload, true, lineRows, buildFileTree) : ''
  const data = JSON.stringify(payload)
    .replaceAll('<', '\\u003c')
    .replaceAll('>', '\\u003e')
    .replaceAll('&', '\\u0026')
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; connect-src 'none'">
<title>Code review · #${initial}</title><style>${css}</style></head><body>
${sprite()}<div id="app">${fallback}</div>${withPreview ? '' : '<noscript>Enable JavaScript to browse this offline report.</noscript>'}
<script id="payload" type="application/json">${data}</script><script>${script}</script>
</body></html>\n`
}
