import { defineConfig } from 'tsdown'

/** Bundle the Loader entries separately so neither depends on an unpublished chunk. */
export default defineConfig(['index', 'slot'].map(name => ({
  entry: [`lib/types/${name}.js`],
  outDir: 'lib',
  format: 'esm' as const,
  platform: 'node' as const,
  target: 'es2024' as const,
  fixedExtension: false,
  dts: false,
  clean: false,
})))
