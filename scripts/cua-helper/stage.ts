/** Stage the signed helper artifact for the Desktop target or the dual-architecture npm package. */
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { cuaHelperSourceDigest } from './build-inputs.ts'
import { cuaHelperArchitectures, stageCuaHelperPayload } from './payload.ts'

const { values } = parseArgs({ options: { from: { type: 'string' } }, allowPositionals: false })
if (!values.from) throw new Error('Usage: stage.ts --from <extracted-helper-artifact>')
const root = resolve(import.meta.dirname, '../..')
const expected = { architectures: cuaHelperArchitectures(process.env.CUA_DESKTOP_ARCH), sourceDigest: cuaHelperSourceDigest(root),
  ...(process.env.CUA_EXPECTED_BUILD_KEY === undefined ? {} : { buildKey: process.env.CUA_EXPECTED_BUILD_KEY }) }
stageCuaHelperPayload(resolve(values.from), resolve(root, 'packages/computer-use/cua-macos'), expected)
console.log(`CUA helper staged for source digest ${expected.sourceDigest}`)
