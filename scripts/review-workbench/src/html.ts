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
  'languages',
  'image',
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
// Share each image across the offline reader, static preview and repeated-patch view.
function artworkTable() {
  const images = new Map<string, string>()
  function reference(text: string) {
    const id = images.get(text) ?? 'art-' + String(images.size)
    images.set(text, id)
    return id
  }
  function index(report: Report): Report {
    const files = report.files.map((file) => {
      if (!file.svg) return file
      const { base, head } = file.svg
      return { ...file, svg: { ...(base && { base: reference(base) }), ...(head && { head: reference(head) }) } }
    })
    return { ...report, files }
  }
  function markup() {
    return [...images].map(([text, id]) => {
      const data = Buffer.from(text).toString('base64')
      return `<image id="${id}" width="100%" height="100%" href="data:image/svg+xml;base64,${data}"/>`
    }).join('')
  }
  return { index, markup }
}
function sprite(artwork: string) {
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
  return `<!-- Lucide icons\n${license}\n--><svg aria-hidden="true" width="0" height="0" style="position:absolute">${symbols}<defs>${artwork}</defs></svg>`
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
  const artwork = artworkTable()
  const payload = {
    formatVersion: reportVersion, initial, repository, ...(stack === undefined ? {} : { stack }),
    reports: (await Promise.all(reports.map(formatDeclarations))).map(artwork.index),
  }
  const fallback = withPreview ? workbench(payload, true, lineRows, buildFileTree) : ''
  const data = JSON.stringify(payload)
    .replaceAll('<', '\\u003c')
    .replaceAll('>', '\\u003e')
    .replaceAll('&', '\\u0026')
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; connect-src 'none'">
<title>Code review · #${initial}</title><style>${css}</style></head><body>
${sprite(artwork.markup())}<div id="app">${fallback}</div>${withPreview ? '' : '<noscript>Enable JavaScript to browse this offline report.</noscript>'}
<script id="payload" type="application/json">${data}</script><script>${script}</script>
</body></html>\n`
}
