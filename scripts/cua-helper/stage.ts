/** Stage a verified helper for the selected provider package. */
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { cuaHelperSourceDigest } from './build-inputs.ts'
import { stageCuaHelperPayload } from './payload.ts'
import { stageCuaHelperPayloadWindows } from './payload-windows.ts'

const { values } = parseArgs({
  options: { from: { type: 'string' }, platform: { type: 'string', default: 'macos' } }, allowPositionals: false,
})
if (!values.from || !['macos', 'windows'].includes(values.platform)) {
  throw new Error('Usage: stage.ts --from <extracted-helper-artifact> [--platform macos|windows]')
}
const root = resolve(import.meta.dirname, '../..')
const buildKey = process.env.CUA_EXPECTED_BUILD_KEY
if (values.platform === 'windows') {
  if (!buildKey || !/^[a-f0-9]{64}$/u.test(buildKey)) throw new Error('CUA_EXPECTED_BUILD_KEY must be a lowercase SHA-256 for Windows')
  stageCuaHelperPayloadWindows(resolve(values.from), resolve(root, 'packages/experimental/cua-windows'), { buildKey })
  console.log(`Windows CUA helper staged for build key ${buildKey}`)
} else {
  const expected = { sourceDigest: cuaHelperSourceDigest(root), ...(buildKey === undefined ? {} : { buildKey }) }
  stageCuaHelperPayload(resolve(values.from), resolve(root, 'packages/experimental/cua-macos'), expected)
  console.log(`CUA helper staged for source digest ${expected.sourceDigest}`)
}
