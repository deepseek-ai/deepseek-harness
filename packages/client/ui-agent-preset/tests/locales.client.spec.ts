/** Web-localized copy for the shipped presets and declared copy for every other row. */

import { describe, expect, it } from 'vitest'
import { de, en, es, fr, ja, presetDisplayText, pt, ru, zh } from '../src/client/locales.ts'

const translate = (bundle: typeof en) => (key: keyof typeof en): string => bundle[key]

describe('preset display copy', () => {
  it.each([
    ['standard', 'presetStandardName', 'presetStandardDescription'],
    ['chat', 'presetChatName', 'presetChatDescription'],
    ['ptc', 'presetAgentName', 'presetAgentDescription'],
    ['minimal', 'presetMinimalName', 'presetMinimalDescription'],
  ] as const)('localizes the shipped %s preset in English, Chinese, and Japanese', (id, nameKey, descriptionKey) => {
    const preset = { id }

    expect(presetDisplayText(preset, translate(en)))
      .toEqual({ name: en[nameKey], description: en[descriptionKey] })
    expect(presetDisplayText(preset, translate(zh)))
      .toEqual({ name: zh[nameKey], description: zh[descriptionKey] })
    expect(presetDisplayText(preset, translate(ja)))
      .toEqual({ name: ja[nameKey], description: ja[descriptionKey] })
  })

  it.each([
    { language: 'English', name: 'Agent Mode', bundle: en, opening: 'Write code', permission: 'apps you authorize' },
    { language: 'Chinese', name: '智能体模式', bundle: zh, opening: '编写代码', permission: '你授权的应用' },
    { language: 'Japanese', name: 'エージェントモード', bundle: ja, opening: 'コードの作成', permission: '許可' },
    { language: 'Spanish', name: 'Modo agente', bundle: es, opening: 'Escriba código', permission: 'aplicaciones que autorice' },
    { language: 'French', name: 'Mode agent', bundle: fr, opening: 'Écrivez du code', permission: 'applications que vous autorisez' },
    { language: 'German', name: 'Agentenmodus', bundle: de, opening: 'Schreiben Sie Code', permission: 'freigegeben' },
    { language: 'Russian', name: 'Режим агента', bundle: ru, opening: 'Пишите код', permission: 'к которым вы разрешите доступ' },
    { language: 'Portuguese', name: 'Modo agente', bundle: pt, opening: 'Escreva código', permission: 'aplicativos que você autorizar' },
  ])('shows the Agent Mode name and app permission guidance in $language', ({ name, bundle, opening, permission }) => {
    const display = presetDisplayText({ id: 'ptc' }, translate(bundle))
    expect(display.name).toBe(name)
    expect(display.description?.startsWith(opening)).toBe(true)
    expect(bundle.guideAgentIntro.startsWith(opening)).toBe(true)
    expect(display.description).toContain(permission)
    expect(bundle.guideAgentExplanation).toContain(permission)
  })

  it.each([
    [en, 'Standard mode'], [zh, '标准模式'], [ja, '標準モード'], [es, 'Modo estándar'],
    [fr, 'Mode standard'], [de, 'Standardmodus'], [ru, 'Стандартный режим'], [pt, 'Modo padrão'],
  ] as const)('identifies the former name $1 on the Legacy switch', (bundle, formerName) => {
    expect(bundle.legacyEnabled).toContain(formerName)
    expect(bundle.presetStandardName).not.toContain(formerName)
  })

  it('includes a complete expected result in every Japanese Agent Mode example', () => {
    const examples = ja.guideAgentUsage.split(/^### /m).slice(1)
    expect(examples).toHaveLength(3)
    for (const example of examples) expect(example.trim()).toMatch(/期待される出力: .+。$/)
  })

  it('keeps declared metadata untranslated for named and unknown presets', () => {
    const fileCopy = { name: '我的标准', description: '团队自己的 preset。' }

    expect(presetDisplayText({ id: 'standard', ...fileCopy }, translate(en)))
      .toEqual(fileCopy)
    expect(presetDisplayText({ id: 'deployment-extra', ...fileCopy }, translate(en)))
      .toEqual(fileCopy)
    expect(presetDisplayText({ id: 'bare' }, translate(en)))
      .toEqual({ name: 'bare' })
  })
})
