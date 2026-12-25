/** Transport for the private comparison page. This module does not derive source relations. */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { TypertAnalysisError } from '@deepseek-ai/dsh-typert-generator'
import type { SourceApiMap, SourceFacts } from './source-evidence.ts'
import type { AssemblyRecipe } from './replay.ts'

/** The version of the three documents carried by a preview manifest. */
export const API_EVIDENCE_VERSION = 8

/** Source evidence labelled with the analyzed checkout's HEAD and working-tree state. */
export interface PreviewSnapshotInput {
  /** HEAD commit of the analyzed checkout. */
  readonly commit: string
  /** Whether Git reports tracked or untracked working-tree changes. */
  readonly dirty: boolean
  /** Source facts and emitted proxy bindings of that commit. */
  readonly evidence: SourceApiMap
  /** Structural recipe of that commit, or the explicit assembly failure. */
  readonly assembly: AssemblyRecipe | { readonly unavailable: string }
}

/** Both compiler faces and the assembly recipe of one commit. It reads the borrowed evidence and never modifies it. */
export class PreviewSnapshot {
  private readonly commit: string
  private readonly dirty: boolean
  private readonly host: SourceFacts
  private readonly client: SourceFacts & Pick<SourceApiMap, 'remote'>
  private readonly assembly: PreviewSnapshotInput['assembly']

  /**
   * Select both compiler faces without filesystem I/O.
   * @param input - HEAD, working-tree state, evidence, and assembly of one checkout.
   * @throws TypertAnalysisError when the evidence lacks the Host or Client compiler face.
   */
  constructor({ commit, dirty, evidence, assembly }: PreviewSnapshotInput) {
    const host = evidence.faces.find(face => face.face === 'host')
    const client = evidence.faces.find(face => face.face === 'client')
    if (!host || !client) throw new TypertAnalysisError('A comparison needs both the Host and Client compiler faces')
    this.commit = commit
    this.dirty = dirty
    this.host = host
    this.client = { ...client, remote: evidence.remote }
    this.assembly = assembly
  }

  /**
   * Write both face documents and the assembly recipe, then the manifest that addresses them.
   * A payload write failure prevents writing the manifest.
   * @param out - absent or empty output directory.
   * @throws TypertAnalysisError when `out` is a non-empty directory; a filesystem error when a document file exists or cannot be written.
   */
  writeTo(out: string): void {
    if (existsSync(out) && readdirSync(out).length > 0) throw new TypertAnalysisError(`Output directory is not empty: ${out}`)
    const version = generatorVersion()
    mkdirSync(out, { recursive: true })
    const save = (file: string, document: object) => {
      const bytes = `${JSON.stringify(document)}\n`
      writeFileSync(join(out, file), bytes, { flag: 'wx' })
      return { file, hash: `sha256:${createHash('sha256').update(bytes).digest('hex')}` }
    }
    const faces = { host: save('host.json', this.host), client: save('client.json', this.client) }
    const compositions = save('compositions.json', this.assembly)
    save('manifest.json', {
      schemaVersion: API_EVIDENCE_VERSION,
      generator: { name: 'dsh-interface-metadata', version },
      source: { commit: this.commit, dirty: this.dirty },
      faces,
      compositions,
    })
  }
}

/** Digest of the current Generator and extractor sources, including the nested fixed API exports. */
function generatorVersion(): string {
  const version = createHash('sha256')
  const generatorSource = fileURLToPath(new URL('src', import.meta.resolve('@deepseek-ai/dsh-typert-generator/package.json')))
  for (const dir of [generatorSource, import.meta.dirname]) {
    const files = readdirSync(dir, { recursive: true, encoding: 'utf8' }).map(name => name.replaceAll('\\', '/'))
    for (const file of files.filter(name => name.endsWith('.ts')).sort()) {
      version.update(`${file}\0`).update(readFileSync(join(dir, file))).update('\0')
    }
  }
  return version.digest('hex').slice(0, 16)
}
