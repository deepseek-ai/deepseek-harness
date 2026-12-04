/** Loads the package and a separate consumer through the real configuration loader. */
import { dirname } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import Include from '@deepseek-ai/cordis-plugin-include'
import Loader from '@deepseek-ai/cordis-plugin-loader'

const configPath = process.argv[2]
if (configPath === undefined) throw new Error('A collector configuration path is required')
const ctx = new Context()
ctx.baseUrl = pathToFileURL(dirname(configPath)).href + '/'
try {
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  await ctx.loader.create({ name: 'cordis:include', config: { path: configPath } })
  await ctx.loader.await()
} finally { await ctx.fiber.dispose() }
