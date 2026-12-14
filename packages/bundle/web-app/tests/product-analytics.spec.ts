import OTel from '@deepseek-ai/dsh-otel'
/** Profile-specific collector policy and bounded shutdown against an unresponsive receiver. */
import { createServer } from 'node:http'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import { composeEntries, loadOverlayPatches, readProfilePatches } from '@deepseek-ai/dsh-app-boot'
import * as Telemetry from '@deepseek-ai/dsh-host-product-telemetry-otel'
import Analytics from '@deepseek-ai/dsh-client-product-analytics'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'

afterEach(() => { vi.unstubAllEnvs() })

it.each([
  ['desktop', undefined, true, 'runtime-version', undefined], ['web', undefined, true, 'runtime-version', undefined],
  ['desktop', '', true, 'runtime-version', ''], ['web', '', true, 'runtime-version', ''],
  ['desktop', undefined, true, 'runtime-version', 'PRODUCT'], ['web', undefined, true, 'runtime-version', 'PRODUCT'],
  ['desktop', undefined, true, 'runtime-version', 'FEEDBACK,PRODUCT'], ['web', undefined, true, 'runtime-version', 'PRODUCT,FEEDBACK'],
  ['desktop', undefined, false, 'runtime-version', 'FEEDBACK'], ['web', undefined, false, 'runtime-version', 'FEEDBACK'],
  ['desktop', 'false', false, 'runtime-version', undefined],
  ['desktop', undefined, false, 'runtime-version', 'DISABLED'], ['web', undefined, false, 'runtime-version', 'DISABLED'],
  ['desktop', undefined, false, 'runtime-version', 'FEEDBACK_ONLY'], ['web', undefined, false, 'runtime-version', 'FEEDBACK_ONLY'],
  ['web', '0', false, 'runtime-version', undefined], ['custom', undefined, false, 'runtime-version', undefined],
  ['web', undefined, false, undefined, undefined],
] as const)('applies the product policy to %s with opt-out %s (mounted %s, runtime %s, mode %s)', async (
  profile, telemetryDisabledEnv, mounted, runtimeVersion, telemetryModeEnv,
) => {
  const received = Promise.withResolvers<string>()
  const server = createServer((req, res) => {
    let body = ''
    req.setEncoding('utf8')
    req.on('data', (chunk: string) => { body += chunk })
    req.once('end', () => {
      received.resolve(body)
      if (profile === 'web') res.writeHead(200, { 'content-type': 'application/json' }).end('{}')
    })
  })
  vi.stubEnv('OTEL_EXPORTER_OTLP_LOGS_COMPRESSION', 'none')
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  onTestFinished(async () => { const closed = once(server, 'close'); server.close(); server.closeAllConnections(); await closed })
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('missing collector address')
  vi.stubEnv('DSH_CLIENT_VERSION', profile === 'desktop' ? 'test-version' : undefined)
  vi.stubEnv('DSH_PRODUCT_ANALYTICS_OTLP_URL', `http://127.0.0.1:${address.port}/logs`)
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  ctx.provide('profileContext', {
    name: profile, ...runtimeVersion === undefined ? {} : { runtimeVersion }, dir: '/profile', patchPath: '/profile/cordis.patch.yml', installAnchor: '/profile/package.json',
    cwd: '/workspace', home: '/home', startedBundles: [], overlayPaths: [], telemetryDisabledEnv, telemetryModeEnv,
  })
  const identity = vi.fn().mockResolvedValue(undefined)
  ctx.provide('deepseekAccount', { getDeviceIdentity: identity } as never)
  await ctx.plugin(OTel)
  ctx.baseUrl = 'file:///'
  await ctx.plugin(Loader).await()
  ctx.loader.builtins.telemetry = Telemetry
  ctx.loader.builtins.analytics = Analytics
  const rows = loadOverlayPatches('analytics', fileURLToPath(new URL('../cordis.patch.yml', import.meta.url)))
    .flatMap(patch => patch.insert ?? []).filter(row => row.id === 'desktop-product-telemetry' || row.id === 'product-analytics')
  const { name, dir, patchPath } = ctx.profileContext
  const patches = readProfilePatches('analytics', ctx.profileContext, {
    name, dir, patchPath, layers: [], skippedBundles: [], patches: [{ insert: rows }],
  })
  const entries = composeEntries([patches]).map(row => ({ ...row, name: row.id === 'desktop-product-telemetry' ? 'cordis:telemetry' : 'cordis:analytics' }))
  await ctx.loader.root.update(entries)
  await ctx.loader.await()
  const entry = ctx.loader.resolve('desktop-product-telemetry')
  expect(entry.disabled).toBe(!mounted)
  if (!mounted) {
    expect(ctx.get('productTelemetry')).toBeUndefined()
    expect(ctx.get('productAnalytics')).toBeUndefined()
    return
  }
  expect(rows[0]!.config).toMatchObject({
    scheduledDelayMillis: 30000, timeoutMillis: 15000, exportTimeoutMillis: 20000, shutdownTimeoutMillis: 2000,
  })
  const analytics = ctx.productAnalytics
  const analyticsFiber = ctx.loader.resolve('product-analytics').fiber
  const telemetryFiber = entry.fiber
  const lifetime = new AbortController()
  onTestFinished(() => { lifetime.abort() })
  const policy = analytics.watchPolicy(lifetime.signal)[Symbol.asyncIterator]()
  expect(await policy.next()).toEqual({ value: true, done: false })
  const emit = vi.spyOn(ctx.productTelemetry, 'emit')
  for (const enabled of [false, true]) {
    const changed = policy.next()
    await ctx.loader.root.update(entries.map(row => row.id === 'product-analytics'
      ? { ...row, config: { ...row.config as Record<string, unknown>, enabled } } : row))
    await ctx.loader.await()
    expect(await changed).toEqual({ value: enabled, done: false })
    expect(ctx.loader.resolve('product-analytics').fiber === analyticsFiber).toBe(true)
    expect(entry.fiber === telemetryFiber).toBe(true)
    if (!enabled) {
      await analytics.report({ eventName: 'desktop_app_launch', timestamp: 1, attributes: {} })
      await analytics.report({ eventName: 'sidebar_menu_click', timestamp: 123, attributes: { menu_name: 'new_session' } })
      expect(emit).not.toHaveBeenCalled()
      expect(identity).not.toHaveBeenCalled()
    }
  }
  await analytics.report({ eventName: 'desktop_app_launch', timestamp: 1, attributes: {} })
  if (profile === 'web') {
    expect(emit).not.toHaveBeenCalled()
    await analytics.report({ eventName: 'sidebar_menu_click', timestamp: 123, attributes: { menu_name: 'new_session' } })
  }
  expect(identity).toHaveBeenCalledOnce()
  expect(emit).toHaveBeenCalledOnce()
  const attributes = emit.mock.calls[0]?.[0].attributes
  expect(attributes?.client_type).toBe(profile)
  expect(attributes?.app_version).toBe(profile === 'web' ? 'runtime-version' : 'test-version')
  expect(attributes).not.toHaveProperty('device_id')
  expect(attributes).not.toHaveProperty('user_id')
  expect(typeof attributes?.os_name).toBe('string')
  expect(typeof attributes?.memory_total_bytes).toBe('number')
  lifetime.abort()
  await policy.return?.()
  if (profile === 'web') {
    await entry.fiber!.dispose()
    const payload = await received.promise
    expect(payload).toContain('deepseek-harness-web')
    expect(payload).toContain('sidebar_menu_click')
    const fields = JSON.parse(payload) as { resourceLogs: { scopeLogs: { logRecords: { attributes: object[] }[] }[] }[] }
    expect(fields.resourceLogs[0]!.scopeLogs[0]!.logRecords[0]!.attributes).toEqual(expect.arrayContaining([
      { key: 'menu_name', value: { stringValue: 'new_session' } },
      { key: 'client_type', value: { stringValue: 'web' } },
      { key: 'app_version', value: { stringValue: 'runtime-version' } },
    ]))
    return
  }
  ctx.productTelemetry.emit({ eventName: 'desktop_upgrade_install_restart_click', body: 'upgrade', timestamp: Date.now() })
  const disposal = entry.fiber!.dispose()
  await received.promise
  await disposal
})
