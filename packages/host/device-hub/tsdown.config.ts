import { globSync } from 'node:fs'
import { sep } from 'node:path'
import { clientBundle } from '../../client/tsdown.client.ts'

// Incremental tsc retains outputs for deleted sources. The package ships declaration and source maps from this tree.
const compilerOutputs = '{js,js.map,d.ts,d.ts.map}'
const sources = globSync('**/*.{ts,tsx}', { cwd: new URL('src/', import.meta.url) })
const keep = sources.map(source => '!lib/types/' + source.split(sep).join('/').replace(/\.tsx?$/u, '.') + compilerOutputs)

export default clientBundle(import.meta.dirname, ['lib/types/index.js'], {
  hostPhase: true,
  lib: { clean: ['lib/types/**/*.' + compilerOutputs, ...keep] },
  // Both published entries must load independently from their allowlisted files.
  companions: [{
    entry: ['lib/types/identity.js'], outDir: 'lib', format: ['esm'], platform: 'node', target: 'es2024',
    fixedExtension: false, dts: false, clean: false,
  }],
})
