import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build, loadConfigFromFile, type Plugin } from 'vite'
import { expect, it, onTestFinished } from 'vitest'

/** Leave every package import unresolved, so a fixture outside the workspace builds without installed packages. */
const externalPackages: Plugin = {
  name: 'fixture-external-packages',
  resolveId: source => /^[./]/u.test(source) ? null : { id: source, external: true },
}

/** Build fixture modules with the application's own plugins, for the page and for Worker bundles, without writing. */
async function bundleShell(files: Readonly<Record<string, string>>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'shell-react-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  for (const [name, source] of Object.entries(files)) await writeFile(join(root, name), source)
  const loaded = await loadConfigFromFile({ command: 'build', mode: 'production' }, fileURLToPath(new URL('../vite.config.ts', import.meta.url)))
  if (!loaded) throw new Error('Expected the Web build configuration')
  // The product isolation check requires the full application's HTML entry.
  const plugins = (loaded.config.plugins ?? []).flat().filter(plugin => !(plugin && typeof plugin === 'object'
    && 'name' in plugin && plugin.name === 'dsh-product-web-bundle-isolation'))
  const workerPlugins = loaded.config.worker?.plugins
  await build({
    ...loaded.config, configFile: false, plugins: [...plugins, externalPackages],
    worker: { ...loaded.config.worker, plugins: () => [...workerPlugins?.() ?? [], externalPackages] },
    root, logLevel: 'silent',
    build: { write: false, rollupOptions: { input: join(root, 'entry.js') } },
  })
}

it.each(['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client'])('rejects a shell entry that imports %s', async (specifier) => {
  await expect(bundleShell({ 'entry.js': `import ${JSON.stringify(specifier)}\n` }))
    .rejects.toThrow(new RegExp(`web shell: \\S+/entry\\.js imports "${specifier}"\\. The @deepseek-ai/dsh-client-ui-react Client row supplies React`, 'u'))
})

it('names the dependency that imports React when the entry reaches it indirectly', async () => {
  await expect(bundleShell({ 'entry.js': 'import \'./dependency.js\'\n', 'dependency.js': 'import \'react\'\n' }))
    .rejects.toThrow(/web shell: \S+\/dependency\.js imports "react"\./u)
})

it('rejects React in a Worker bundle of the shell', async () => {
  await expect(bundleShell({
    'entry.js': 'import Task from \'./task.js?worker\'\nexport default Task\n',
    'task.js': 'import \'react-dom\'\n',
  })).rejects.toThrow(/web shell: \S+\/task\.js imports "react-dom"\./u)
})

it('builds a shell graph that imports Cordis, Zod, and packages whose names only start with react', async () => {
  await expect(bundleShell({
    'entry.js': 'import \'@deepseek-ai/cordis\'\nimport \'zod\'\nimport \'react-virtual-fixture\'\nimport \'./task.js?worker\'\n',
    'task.js': 'import \'zod\'\n',
  })).resolves.toBeUndefined()
})
