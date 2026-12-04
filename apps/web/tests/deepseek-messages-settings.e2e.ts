/** Web provider credentials, environment fallback, and DeepSeek model selection. */
import { readFile } from 'node:fs/promises'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, webkit, type Browser, type Page } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import { BlockAssembler, createUserMessage, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import { createLaunchEnvironmentSnapshot } from '@deepseek-ai/dsh-launch-environment'
import {
  captureStableAria, compareOrRefreshGolden, launchWebScaffold,
  watchConsole, webSnapshotMode, type WebScaffold,
} from './scaffold.ts'
import { openSettings, connectFreshWorkspaceZh, saveFailureShot, ZH_BROWSER_LOCALE } from './support.ts'

const EXPECTED = fileURLToPath(new URL('./expected/deepseek-messages-settings/', import.meta.url))

it.skipIf(webSnapshotMode() === 'record').each(['deepseek-official', 'google', 'openai', 'acme-gateway'])(
  'clears the saved %s key and sends the next request with environment authentication', async (provider) => {
    const messages = provider === 'deepseek-official'
    const google = provider === 'google'
    const ref = credentialRef(messages ? 'DEEPSEEK_API_KEY' : `${provider.toUpperCase().replaceAll('-', '_')}_API_KEY`)
    const envRef = google ? 'GEMINI_API_KEY' : ref
    const calls: { path: string; key: string | undefined }[] = []
    const server = createServer((request, response) => {
      request.on('end', () => {
        const key = request.headers[messages ? 'x-api-key' : google ? 'x-goog-api-key' : 'authorization']
        calls.push({ path: request.url ?? '', key: typeof key === 'string' ? key : undefined })
        const events = messages ? [
          { type: 'message_start', message: { id: 'clear', type: 'message', role: 'assistant', model: 'clear-model', content: [], usage: { input_tokens: 1, output_tokens: 0 } } },
          { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
          { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'connection-ok' } },
          { type: 'content_block_stop', index: 0 },
          { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } },
          { type: 'message_stop' },
        ] : google ? [{ candidates: [{ content: { role: 'model', parts: [{ text: 'connection-ok' }] }, finishReason: 'STOP' }] }]
          : [{ id: 'clear', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { content: 'connection-ok' }, finish_reason: null }] },
            { id: 'clear', object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }]
        response.writeHead(200, { 'content-type': 'text/event-stream' })
        response.end(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''))
      })
      request.resume()
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    let scaffold: WebScaffold | undefined
    let browser: Browser | undefined
    try {
      const address = server.address()
      if (address === null || typeof address === 'string') throw new Error('Missing credential test listener')
      const baseURL = `http://127.0.0.1:${String(address.port)}/configured`
      scaffold = await launchWebScaffold({
        deepSeekMissingCredential: true,
        openInAppEnvironment: createLaunchEnvironmentSnapshot([{ source: 'process', values: { [envRef]: 'fixture-environment-key' } }]),
      })
      const profile = { apiKeyEnv: ref, baseURL, models: [{ id: 'clear-model' }],
        ...messages || google ? {} : { api: 'openai-completions' } }
      await scaffold.ctx.settings.mutate(messages ? 'llm-deepseek' : 'llm-pi-ai', [{
        op: 'set', path: messages ? [] : ['providers', provider], value: profile,
      }])
      await scaffold.ctx.credentials.set(ref, 'fixture-saved-key')
      const runtime = scaffold.ctx
      const generate = async (): Promise<void> => {
        const assembler = new BlockAssembler()
        const chunks: StreamChunk[] = []
        for await (const chunk of runtime.llm.stream({ provider, model: 'clear-model',
          messages: [createUserMessage({ content: [{ type: 'text', text: 'Reply connection-ok' }], source: { kind: 'user' } })] })) {
          chunks.push(chunk)
          assembler.push(chunk)
        }
        expect(assembler.message({ provider, model: 'clear-model' }).content, JSON.stringify(chunks))
          .toContainEqual({ type: 'text', text: 'connection-ok' })
      }
      await generate()
      browser = await chromium.launch()
      const page = await browser.newPage({ locale: ZH_BROWSER_LOCALE })
      await page.goto(scaffold.authenticatedUrl)
      await openSettings(page, 'zh')
      const dialog = page.getByRole('dialog', { name: '设置' })
      await dialog.getByRole('button', { name: '模型', exact: true }).click()
      const edit = dialog.getByRole('button', { name: `编辑 ${messages ? 'DeepSeek API (deepseek-official)' : provider}`, exact: true })
      await edit.click()
      // This row's card alone, found by the row's name because an open row has
      // no Edit button. Between the credential delete and the profile
      // write that restores native auth, google's row reports no usable
      // provider and the page mounts the DeepSeek first-run setup card, whose
      // key field would answer a dialog-wide count.
      const card = dialog.locator('li').filter({ has: page.getByText(messages ? 'DeepSeek API' : provider, { exact: true }) })
      const key = card.getByLabel('API 密钥', { exact: true })
      const clear = card.getByRole('button', { name: '清除 API 密钥', exact: true })
      await clear.click()
      expect(await key.getAttribute('placeholder')).toBe(`留空使用环境认证（${envRef}）`)
      // Only the placeholder speaks for the cleared field; no hint sits below it.
      expect(await card.locator('[id$="-credential-hint"]').count()).toBe(0)
      expect((await runtime.credentials.resolve(ref))?.source).toBe('file')
      if (messages) await compareOrRefreshGolden(join(EXPECTED, 'clear-key.expected.md'),
        await captureStableAria(page, '[role="dialog"]', scaffold.workspaceCwd), webSnapshotMode())
      await dialog.getByRole('button', { name: '取消', exact: true }).click()
      expect((await runtime.credentials.resolve(ref))?.source).toBe('file')
      await edit.click()
      await clear.click()
      await dialog.getByRole('button', { name: '保存', exact: true }).click()
      await expect.poll(() => key.count(), { timeout: 10_000 }).toBe(0)
      await generate()
      expect(calls).toHaveLength(2)
      expect(calls[0]?.key).toBe(messages || google ? 'fixture-saved-key' : 'Bearer fixture-saved-key')
      expect(calls[1]).toEqual({ path: calls[0]?.path,
        key: messages || google ? 'fixture-environment-key' : 'Bearer fixture-environment-key' })
      expect(calls[1]?.path).toContain('/configured/')
      expect(await readFile(join(scaffold.harnessHome, '.credentials.yaml'), 'utf8')).not.toContain('fixture-saved-key')
      await edit.click()
      await dialog.getByText(`已检测到环境变量（${envRef}）`, { exact: true }).waitFor()
      await dialog.getByRole('button', { name: '高级设置', exact: true }).click()
      expect(await dialog.getByLabel('API 地址', { exact: true }).inputValue()).toBe(baseURL)
      expect(await clear.count()).toBe(0)
    } finally {
      try { await browser?.close() } finally {
        try { await scaffold?.close() } finally {
          await new Promise<void>((resolve, reject) => server.close((error) => {
            if (error === undefined) resolve()
            else reject(error)
          }))
        }
      }
    }
  },
)

it.skipIf(webSnapshotMode() === 'record').each([{ name: 'Chromium', engine: chromium }, { name: 'WebKit', engine: webkit }])(
  'shows a saved Anthropic key read-only and replaces it from the replace action in $name', async ({ engine }) => {
    const scaffold = await launchWebScaffold({ deepSeekMissingCredential: true })
    const ref = credentialRef('ANTHROPIC_API_KEY')
    let browser: Browser | undefined
    try {
      await scaffold.ctx.settings.mutate('llm-pi-ai', [
        { op: 'set', path: ['providers', 'anthropic'], value: { apiKeyEnv: ref } },
      ])
      await scaffold.ctx.credentials.set(ref, 'fixture-protected-old-key')
      browser = await engine.launch()
      const page = await browser.newPage({ locale: ZH_BROWSER_LOCALE })
      await page.goto(scaffold.authenticatedUrl)
      await openSettings(page, 'zh')
      const dialog = page.getByRole('dialog', { name: '设置' })
      await dialog.getByRole('button', { name: '模型', exact: true }).click()
      const edit = dialog.getByRole('button', { name: '编辑 anthropic', exact: true })
      await edit.click()
      // This row's card alone, found by the row's name because an open row has
      // no Edit button: the dialog can show another provider's card, with its
      // own key field, beside this row.
      const card = dialog.locator('li').filter({ has: page.getByText('anthropic', { exact: true }) })
      const key = card.getByLabel('API 密钥', { exact: true })
      const replace = card.getByRole('button', { name: '更换 API 密钥', exact: true })
      const clear = card.getByRole('button', { name: '清除 API 密钥', exact: true })
      const savedPreview = card.getByText(`fixture-prote${'•'.repeat(8)}-key`, { exact: true })
      // A click here lands outside the key field and on no control.
      const elsewhere = dialog.getByRole('heading', { name: '模型', exact: true })
      await savedPreview.waitFor()
      expect(await key.count()).toBe(0)
      expect(await page.locator('body').innerHTML()).not.toContain('fixture-protected-old-key')
      await replace.click()
      await expect.poll(() => key.evaluate(input => input === document.activeElement)).toBe(true)
      expect(await key.getAttribute('placeholder')).toBe('输入新的 API 密钥')
      expect(await key.inputValue()).toBe('')
      expect(await card.getByRole('button', { name: '显示密钥' }).count()).toBe(0)
      await elsewhere.click()
      await savedPreview.waitFor()
      expect(await key.count()).toBe(0)
      await clear.click()
      expect(await key.getAttribute('placeholder')).toBe('留空使用环境认证（ANTHROPIC_AUTH_TOKEN）')
      expect(await card.locator('[id$="-credential-hint"]').count()).toBe(0)
      await card.getByRole('button', { name: '取消', exact: true }).click()
      await edit.click()
      await savedPreview.waitFor()
      await replace.click()
      await key.pressSequentially('fixture-new-key')
      const caret = () => key.evaluate(input => (input as HTMLInputElement).selectionStart)
      await key.click({ position: { x: 8, y: 16 } })
      expect(await caret()).toBe(0)
      await key.press('ArrowRight')
      expect(await caret()).toBe(1)
      await key.press('ArrowLeft')
      expect(await caret()).toBe(0)
      // The reveal button belongs to the field, so pressing it keeps the input.
      await card.getByRole('button', { name: '显示密钥', exact: true }).click()
      expect(await key.getAttribute('type')).toBe('text')
      expect(await key.inputValue()).toBe('fixture-new-key')
      await key.fill('"fixture-new-key"')
      await elsewhere.click()
      await card.getByText('该 API 密钥格式错误，请检查。', { exact: true }).waitFor()
      expect(await key.inputValue()).toBe('"fixture-new-key"')
      await key.fill('fixture-new-key')
      await elsewhere.click()
      await card.getByText('•'.repeat('fixture-new-key'.length), { exact: true }).waitFor()
      expect(await key.count()).toBe(0)
      expect(await page.locator('body').innerHTML()).not.toContain('fixture-new-key')
      await replace.click()
      expect(await key.inputValue()).toBe('fixture-new-key')
      expect(await key.getAttribute('type')).toBe('password')
      await card.getByRole('button', { name: '保存', exact: true }).click()
      // The editor closes before the save's reload lands, and an Edit press
      // while the settings snapshot is loading is dropped. The saved notice is
      // published by that reload's completion, so waiting for it also makes the
      // reopen below deterministic.
      await dialog.getByText('已保存 anthropic。', { exact: true }).waitFor()
      expect(await scaffold.ctx.credentials.resolve(ref)).toEqual({ source: 'file', value: 'fixture-new-key' })
      await expect.poll(() => key.count(), { timeout: 10_000 }).toBe(0)
      await edit.click()
      await card.getByText('•'.repeat('fixture-new-key'.length), { exact: true }).waitFor()
      expect(await key.count()).toBe(0)
      expect(await page.locator('body').innerHTML()).not.toContain('fixture-new-key')
    } finally {
      try { await browser?.close() } finally { await scaffold.close() }
    }
  },
)

it.each([{ name: 'Chromium', engine: chromium }, { name: 'WebKit', engine: webkit }])(
  'keeps a foreign model drag from editing another provider input in $name', async ({ engine }) => {
    const scaffold = await launchWebScaffold({ deepSeekMissingCredential: true })
    let browser: Browser | undefined
    try {
      browser = await engine.launch()
      const page = await browser.newPage({ viewport: { width: 1680, height: 1000 }, locale: ZH_BROWSER_LOCALE })
      const tripwire = watchConsole(page)
      await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      await page.getByRole('dialog', { name: '开始使用', exact: true }).getByRole('button', { name: '添加 API Key', exact: true }).click()
      await page.getByRole('dialog', { name: '添加一个 API Key 开始使用' }).getByRole('button', { name: '稍后配置' }).click()
      await openSettings(page, 'zh')
      const dialog = page.getByRole('dialog', { name: '设置', exact: true })
      await dialog.getByRole('button', { name: '模型', exact: true }).click()
      const setup = dialog.getByText('DeepSeek API', { exact: true }).locator('xpath=ancestor::li')
      await dialog.getByRole('button', { name: '添加模型提供商' }).click()
      await dialog.getByRole('tab', { name: '自定义模型 API' }).click()
      const custom = dialog.getByRole('tabpanel', { name: '自定义模型 API' })
      await custom.getByRole('button', { name: '添加模型', exact: true }).click()
      const target = custom.getByLabel('模型 ID 1', { exact: true })
      await target.fill('foreign-model')
      const before = scaffold.ctx.settings.describe({ redactSecrets: true }).map(row => ({ ns: row.ns, value: row.value }))
      const rows = setup.locator('[data-row-key]')
      const order = await rows.evaluateAll(rows => rows.map(row => row.textContent))
      expect(order[0]).toContain('deepseek-flash')
      const source = rows.first().getByText('deepseek-flash', { exact: true })
      await source.dragTo(target)
      expect(await target.inputValue()).toBe('foreign-model')
      expect(await rows.evaluateAll(rows => rows.map(row => row.textContent))).toEqual(order)
      expect(scaffold.ctx.settings.describe({ redactSecrets: true }).map(row => ({ ns: row.ns, value: row.value }))).toEqual(before)
      expect(tripwire.pageErrors).toEqual([])
    } finally {
      try {
        await browser?.close()
      } finally {
        await scaffold.close()
      }
    }
  }, 60_000,
)

describe.skipIf(webSnapshotMode() === 'record')('web e2e: DeepSeek Messages settings', () => {
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let tripwire: ReturnType<typeof watchConsole>

  beforeAll(async () => {
    scaffold = await launchWebScaffold({ deepSeekMissingCredential: true })
    browser = await chromium.launch()
    page = await browser.newPage({ viewport: { width: 1680, height: 1000 }, locale: ZH_BROWSER_LOCALE })
    tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
  }, 120_000)

  afterAll(async () => {
    try {
      await browser?.close()
    } finally {
      await scaffold?.close()
    }
  })

  it('offers one DeepSeek card and saves Messages settings using the existing credential reference', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-deepseek-messages-settings'))
    expect(scaffold.ctx.llm.listProviders()).toContainEqual({ id: 'deepseek-official', name: 'DeepSeek API' })
    expect(scaffold.ctx.llm.listProviders().filter(provider => provider.id === 'deepseek-official')).toHaveLength(1)
    expect(scaffold.ctx.agentDefaultModel.currentSelection()).toEqual({ provider: 'deepseek-official', model: 'deepseek-flash' })
    await page.getByRole('dialog', { name: '开始使用', exact: true }).getByRole('button', { name: '添加 API Key', exact: true }).click()
    const onboarding = page.getByRole('dialog', { name: '添加一个 API Key 开始使用' })
    await onboarding.getByLabel('API 密钥', { exact: true }).fill('sk-messages-onboarding')
    await onboarding.getByRole('button', { name: '保存并继续' }).click()
    await onboarding.waitFor({ state: 'detached' })
    await openSettings(page, 'zh')
    const dialog = page.getByRole('dialog', { name: '设置', exact: true })
    await dialog.getByRole('button', { name: '模型', exact: true }).click()
    await dialog.getByText('DeepSeek API', { exact: true }).waitFor()
    expect(await dialog.getByText('DeepSeek API', { exact: true }).count()).toBe(1)
    await dialog.getByText('DeepSeek API', { exact: true }).locator('xpath=ancestor::li').getByRole('button', { name: '编辑' }).click()
    const messages = dialog
    const key = messages.getByLabel('API 密钥', { exact: true })
    const replace = messages.getByRole('button', { name: '更换 API 密钥', exact: true })
    await messages.getByText(`sk-messa${'•'.repeat(10)}ding`, { exact: true }).waitFor()
    expect(await key.count()).toBe(0)
    await messages.getByRole('button', { name: '高级设置', exact: true }).click()
    expect(await messages.getByLabel('API 地址', { exact: true }).getAttribute('placeholder'))
      .toBe('https://api.deepseek.com/anthropic（默认使用环境 DEEPSEEK_BASE_URL）')
    await compareOrRefreshGolden(join(EXPECTED, 'cards.expected.md'),
      await captureStableAria(page, '[role="dialog"]', scaffold.workspaceCwd), webSnapshotMode())
    await replace.click()
    await key.fill('sk-e2e-messages')
    await messages.getByLabel('API 地址', { exact: true }).fill('https://messages.example/anthropic')
    await messages.getByRole('button', { name: '模型选项 1', exact: true }).click()
    expect(await messages.getByLabel('模型 ID 1').inputValue()).toBe('deepseek-flash')
    await messages.getByLabel('显示名称 1', { exact: true }).fill('Messages Flash')
    await messages.getByRole('button', { name: '保存', exact: true }).click()
    await dialog.getByText('已保存 DeepSeek API (deepseek-official)。', { exact: true }).waitFor()

    const settings = await readFile(join(scaffold.harnessHome, 'profiles', 'scaffold', 'cordis.patch.yml'), 'utf8')
    expect(settings).toContain('https://messages.example/anthropic')
    expect(settings).toContain('id: llm-deepseek')
    await expect(scaffold.ctx.llm.resolveModelInfo('deepseek-official', 'deepseek-flash')).resolves.toMatchObject({
      name: 'Messages Flash', inputModalities: ['text', 'image'], systemPromptUpdate: 'in-history',
    })
    expect(scaffold.ctx.settings.describe().find(row => row.ns === 'llm-deepseek')?.value).not.toHaveProperty('protocol')
    expect(settings).not.toContain('sk-e2e-')
    const credentials = await readFile(join(scaffold.harnessHome, '.credentials.yaml'), 'utf8')
    expect(credentials).toContain('DEEPSEEK_API_KEY: sk-e2e-messages')
    expect(credentials).not.toContain('DEEPSEEK_MESSAGES_API_KEY')
    expect(await page.locator('body').innerText()).not.toContain('sk-e2e-')
    await dialog.getByRole('button', { name: '编辑 DeepSeek API (deepseek-official)', exact: true }).click()
    await messages.getByText('•'.repeat('sk-e2e-messages'.length), { exact: true }).waitFor()
    await replace.click()
    expect(await key.inputValue()).toBe('')
    expect(await key.getAttribute('type')).toBe('password')
    await key.fill('sk-cancelled-replacement')
    // An emptied replacement keeps the saved key instead of staging its removal.
    await key.fill('')
    expect(await key.getAttribute('placeholder')).toBe('输入新的 API 密钥')
    await key.fill('sk-cancelled-replacement')
    await messages.getByRole('button', { name: '取消', exact: true }).click()
    expect(await readFile(join(scaffold.harnessHome, '.credentials.yaml'), 'utf8')).toBe(credentials)
    await page.keyboard.press('Escape')
    await connectFreshWorkspaceZh(page, scaffold.workspaceCwd, 'messages-settings-e2e')
    await page.getByRole('button', { name: /^选择模型/ }).click()
    await page.getByRole('menuitem', { name: /模型/ }).click()
    await page.getByRole('menuitemradio', { name: 'Messages Flash', exact: true }).waitFor()
    await compareOrRefreshGolden(join(EXPECTED, 'picker.expected.md'),
      await captureStableAria(page, '[role="group"][aria-label="模型与推理等级"]', scaffold.workspaceCwd), webSnapshotMode())
    await page.keyboard.press('Escape')
    await page.getByRole('menuitem', { name: /推理等级/ }).click()
    // The adapter accepts `off` in requests and keeps it out of the picker.
    await expect.poll(() => page.getByRole('menuitemradio').allTextContents()).toEqual(['Low', 'High', 'Max'])
    const effortWeights = await page.getByRole('menuitemradio').evaluateAll(rows => rows.map(row =>
      getComputedStyle(row.querySelector('span span')!).fontWeight,
    ))
    expect(new Set(effortWeights)).toEqual(new Set(['400']))
    expect(tripwire.pageErrors).toEqual([])
  }, 60_000)

  it('selects an available DeepSeek model after provider settings remove the default', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-deepseek-messages-default'))
    await page.keyboard.press('Escape')
    await scaffold.ctx.agentDefaultModel.saveSelection({ provider: 'deepseek-official', model: 'deepseek-v4-flash' })
    const patchPath = join(scaffold.harnessHome, 'profiles', 'scaffold', 'cordis.patch.yml')
    expect(await readFile(patchPath, 'utf8')).toContain('model: deepseek-v4-flash')
    await page.reload({ waitUntil: 'load' })
    const input = page.locator('[data-composer-input]').first()
    const trigger = page.getByRole('button', { name: '请选择模型', exact: true })
    await trigger.waitFor()
    expect(scaffold.ctx.agentDefaultModel.currentSelection()).toEqual({
      provider: 'deepseek-official', model: 'deepseek-v4-flash',
    })
    await expect.poll(() => input.getAttribute('contenteditable')).toBe('true')
    await trigger.click()
    await page.getByRole('menuitemradio', { name: 'Messages Flash', exact: true }).click()
    await expect.poll(() => input.getAttribute('contenteditable')).toBe('true')
    await expect.poll(() => scaffold.ctx.agentDefaultModel.currentSelection()).toMatchObject({
      provider: 'deepseek-official', model: 'deepseek-flash',
    })
    const settings = await readFile(patchPath, 'utf8')
    expect(settings).not.toContain('id: agent-default-model')
    expect(tripwire.pageErrors).toEqual([])
  }, 60_000)
})
