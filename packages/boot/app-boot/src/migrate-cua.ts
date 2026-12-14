/** Upgrade the profile selection of Computer Use to its built-in settings row. */
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isMap, isSeq, parseDocument, type Document, type YAMLSeq } from 'yaml'
import type { ProfileManifest } from './profile.ts'

const retired = '@deepseek-ai/dsh-cua-bundle'
const web = '@deepseek-ai/dsh-web-app'

function replaceFile(path: string, contents: string): void {
  const target = existsSync(path) ? realpathSync(path) : path
  const temporary = target + '.' + randomUUID()
  try {
    writeFileSync(temporary, contents, { flag: 'wx', mode: existsSync(target) ? statSync(target).mode : 0o600 })
    renameSync(temporary, target)
  } finally {
    rmSync(temporary, { force: true })
  }
}

const yamlOptions = { customTags: [{ tag: 'tag:yaml.org,2002:js', resolve: (value: string) => value }] }

function sequence(text: string, path: string): { document: Document; rows: YAMLSeq } {
  const document = parseDocument(text, yamlOptions)
  if (document.errors[0]) throw document.errors[0]
  if (!isSeq(document.contents)) {
    throw /* plain-error: invalid local profile patch at startup. */ new Error(`Expected a patch list in ${path}`)
  }
  return { document, rows: document.contents }
}

/**
 * Preserve an enabled installation before removing its old package reference. A custom profile without
 * the Web composition receives the native rows in its own patch. Retried loads recognize those rows.
 * @param dir Profile directory.
 * @param manifest Current profile manifest.
 * @param webDirectory Resolve the installed Web composition for a custom profile.
 * @returns Manifest after any required migration.
 */
export function migrateCuaBundle(dir: string, manifest: ProfileManifest, webDirectory: () => string): ProfileManifest {
  const bundles = manifest.dsh?.profile?.bundles ?? []
  const selected = bundles.includes(retired)
  if (!selected && !Object.hasOwn(manifest.dependencies ?? {}, retired)) return manifest
  if (selected) {
    const path = join(dir, 'cordis.patch.yml')
    const { document, rows } = sequence(existsSync(path) ? readFileSync(path, 'utf8') : '[]', path)
    rows.flow = false
    const hasRows = rows.items.some((item) => {
      const insert = isMap(item) && item.get('insert')
      return isSeq(insert) && insert.items.some(row => isMap(row) && row.get('id') === 'cua-runtime')
    })
    if (!bundles.includes(web) && !hasRows) {
      const source = join(webDirectory(), 'cua.patch.yml')
      rows.items.unshift(...sequence(readFileSync(source, 'utf8'), source).rows.items)
    }
    const overrides = rows.items.findLast(item => isMap(item) && item.get('id') === 'ui-cua'
      && (!item.has('name') || item.get('name') === '@deepseek-ai/dsh-cua') && item.has('config'))
    if (isMap(overrides)) {
      const config = overrides.get('config')
      if (!isMap(config)) {
        throw /* plain-error: invalid local profile setting at startup. */ new Error(`Cannot migrate ui-cua.config in ${path}: expected a mapping`)
      }
      if (!config.has('enabled')) config.set('enabled', true)
    } else {
      rows.add(document.createNode({ id: 'ui-cua', name: '@deepseek-ai/dsh-cua', config: { enabled: true } }))
    }
    replaceFile(path, String(document))
  }
  const next = { ...manifest }
  if (selected) next.dsh = { ...manifest.dsh, profile: { ...manifest.dsh?.profile, bundles: bundles.filter(name => name !== retired) } }
  if (manifest.dependencies && Object.hasOwn(manifest.dependencies, retired)) {
    next.dependencies = Object.fromEntries(Object.entries(manifest.dependencies).filter(([name]) => name !== retired))
  }
  replaceFile(join(dir, 'package.json'), JSON.stringify(next, undefined, 2) + '\n')
  return next
}
