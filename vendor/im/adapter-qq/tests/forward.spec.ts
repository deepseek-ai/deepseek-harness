/**
 * Decoding of QQ official-bot merged-forward dumps (`[群聊的聊天记录]\n=== 消息 1 ===\n…`) into native Satori
 * `<forward>` elements, including embedded media (`<img>`, `<video>`, `<audio>`, `<file>`), nested forwards,
 * quoted replies, `GROUP_MESSAGE_CREATE` leading mentions, `message_type: 102` elements, and quoted dumps.
 */
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Http from '@deepseek-ai/cordis-plugin-http'
import { Satori, type Session } from '@deepseek-ai/cordis-plugin-im-core'
import { normalize, toText, type Element, type Tag } from '@deepseek-ai/satori-element'
import QQBot, {
  Config,
  FORWARD_INDENT_LIMIT,
  parseForwardAttachment,
  parseForwardDump,
  splitForwardContent,
  type GatewayDispatch,
  type QQConfig,
} from '@deepseek-ai/cordis-plugin-im-adapter-qq'

const SELF_ID = '3404886050704567073'
const SELF_UNION = '9210BCC6199FD6F694EF11F55C88DF78'
const GROUP_OPENID = 'B2C3D4E5F6A1B2C3D4E5F6A1B2C3D4E5'
const GROUP_MEMBER = 'A1B2C3D4E5F6A1B2C3D4E5F6A1B2C3D4'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

async function mount() {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(Http)
  await ctx.plugin(Satori)
  ctx.on('http/fetch', () => {
    throw new Error('unexpected network request')
  })
  const config = Config({ appId: '102106848', secret: 'secret', transport: 'none' } as QQConfig)
  await ctx.plugin(QQBot, config)
  const bot = ctx.bots[0] as QQBot
  bot.selfId = SELF_ID
  bot.unionOpenid = SELF_UNION
  bot.user = { id: SELF_ID, name: '测试机器人', isBot: true }
  vi.spyOn(bot, 'acknowledgeInteraction').mockImplementation(async () => {})
  return { ctx, bot }
}

function collection(content: Element, tag: Tag): Element[] {
  const found: Element[] = []
  const walk = (node: Element) => {
    if (node.type === tag) found.push(node)
    for (const child of node.children) walk(child)
  }
  walk(content)
  return found
}

function attrs(element: Element | undefined): Record<string, unknown> {
  return (element?.attrs ?? {}) as Record<string, unknown>
}

function messageOf(sessions: Session[]) {
  expect(sessions).toHaveLength(1)
  expect(sessions[0]!.type).toBe('message')
  return sessions[0]!.message!
}

function groupMessageFrame(content: string, extra: Record<string, unknown> = {}): GatewayDispatch {
  return {
    op: 0,
    s: 10,
    t: 'GROUP_MESSAGE_CREATE',
    id: 'GROUP_MESSAGE_CREATE:fwd',
    d: {
      id: 'ROBOT1.0_forward_1',
      content,
      group_openid: GROUP_OPENID,
      author: { member_openid: GROUP_MEMBER, username: '小明', member_role: 'member' },
      timestamp: '2026-07-21T10:00:00+08:00',
      ...extra,
    },
  }
}

describe('QQ merged-forward parser', () => {
  it('parses attachment lines for images, GIFs, videos, audio, files and URL-less files', () => {
    expect(parseForwardAttachment(
      '类型:图片 文件名:photo.jpg 尺寸:1080x1920 大小:256.5KB URL:https://multimedia.nt.qq.com.cn/img?id=1',
    )).toEqual({
      kind: 'image',
      name: 'photo.jpg',
      width: 1080,
      height: 1920,
      size: Math.round(256.5 * 1024),
      url: 'https://multimedia.nt.qq.com.cn/img?id=1',
    })

    expect(parseForwardAttachment(
      '类型:动图 文件名:sticker.gif 尺寸:122x130 大小:313.2KB URL:https://multimedia.nt.qq.com.cn/gif?id=2',
    )).toMatchObject({ kind: 'image', name: 'sticker.gif', width: 122, height: 130 })

    expect(parseForwardAttachment(
      '类型:视频 文件名:clip.mp4 大小:12.5MB URL:https://multimedia.nt.qq.com.cn/vid?id=3',
    )).toEqual({
      kind: 'video',
      name: 'clip.mp4',
      size: Math.round(12.5 * 1024 * 1024),
      url: 'https://multimedia.nt.qq.com.cn/vid?id=3',
    })

    expect(parseForwardAttachment(
      '类型:语音 文件名:voice.wav 大小:42B URL:https://multimedia.nt.qq.com.cn/aud?id=4',
    )).toEqual({
      kind: 'audio',
      name: 'voice.wav',
      size: 42,
      url: 'https://multimedia.nt.qq.com.cn/aud?id=4',
    })

    expect(parseForwardAttachment('类型:文件 文件名:report final (v2).pdf 大小:2.0GB')).toEqual({
      kind: 'file',
      name: 'report final (v2).pdf',
      size: 2 * 1024 * 1024 * 1024,
    })

    expect(parseForwardAttachment('文件名:no-type.txt')).toBeUndefined()
  })

  it('rejects plain text that lacks QQ forward structure or markers', () => {
    expect(parseForwardDump('普通聊天消息')).toBeUndefined()
    expect(parseForwardDump('=== 消息 1 ===\n[消息内容] 没标题')).toBeUndefined()
    expect(parseForwardDump('[群聊的聊天记录]\n=== 消息 1 ===\n纯文本没有任何字段标记')).toBeUndefined()
    expect(splitForwardContent('前面有普通文本 [群聊的聊天记录]\n=== 消息 1 ===\n[消息内容] 你好')).toBeUndefined()
  })

  it('decodes a GROUP_MESSAGE_CREATE merged forward with media, multiline body, quotes and URL-less files', async () => {
    const { bot } = await mount()
    const dump = [
      '[群聊的聊天记录]',
      '=== 消息 1 ===',
      '[消息内容] <attachmentType="image/jpeg",attachmentIndex=0,description="eyJ0ZXh0IjoiW+WbvueJh10ifQ==">',
      '[发送者] Alice',
      '[附件1] 类型:图片 文件名:a.jpg 尺寸:800x600 大小:120KB URL:https://example.com/a.jpg',
      '',
      '=== 消息 2 ===',
      '[消息内容] 第一行',
      '第二行',
      '[发送者] Bob',
      '[关联消息]',
      '--- 第1条 ---',
      '    [消息内容] 被引用的原话',
      '    [发送者] Alice',
      '    [消息类型] 引用消息',
      '',
      '=== 消息 3 ===',
      '[消息内容] <faceType=6,faceId="0",ext="eyJ0ZXh0IjoiIn0=">',
      '[发送者] Carol',
      '[附件1] 类型:动图 文件名:dance.gif 尺寸:120x120 大小:80KB URL:https://example.com/dance.gif',
      '[附件2] 类型:视频 文件名:demo.mp4 大小:3.5MB URL:https://example.com/demo.mp4',
      '[附件3] 类型:文件 文件名:archive.zip 大小:5MB URL:https://example.com/archive.zip',
      '[附件4] 类型:文件 文件名:missing-url.bin 大小:1KB',
      '',
      '=== 消息 4 ===',
      `[消息内容] 提一下 <@${SELF_UNION}> 不应算直接艾特`,
      '[发送者] Dave',
    ].join('\n')

    const message = messageOf(await bot.decodeDispatch(groupMessageFrame(dump, {
      message_scene: { ext: ['msg_idx=REFIDX_FWD_1=='] },
    })))

    // Mentions inside a forwarded transcript must not mark the outer message as addressing the bot.
    expect(message.mentions.self).toBe(false)

    const forwards = collection(message.content, 'forward')
    expect(forwards).toHaveLength(1)
    expect(attrs(forwards[0]).id).toBe('REFIDX_FWD_1==')

    const images = collection(forwards[0]!, 'img')
    expect(images.map(el => attrs(el))).toEqual([
      { src: 'https://example.com/a.jpg', alt: 'a.jpg', width: 800, height: 600 },
      { src: 'https://example.com/dance.gif', alt: 'dance.gif', width: 120, height: 120 },
    ])
    expect(attrs(collection(forwards[0]!, 'video')[0])).toEqual({
      src: 'https://example.com/demo.mp4',
      name: 'demo.mp4',
    })
    expect(attrs(collection(forwards[0]!, 'file')[0])).toEqual({
      src: 'https://example.com/archive.zip',
      name: 'archive.zip',
      size: 5 * 1024 * 1024,
    })

    const rendered = toText(message.content)
    expect(rendered).toContain('[群聊的聊天记录]')
    expect(rendered).toContain('Alice: [image: a.jpg]')
    expect(rendered).toContain('Bob: [回复 Alice: 被引用的原话] 第一行\n第二行')
    expect(rendered).toContain('[file: missing-url.bin]')
    expect(rendered).not.toContain('<attachmentType=')
    expect(rendered).not.toContain('<faceType=6,')
    // Tree must pass Satori vocabulary normalization cleanly.
    expect(() => normalize(message.content)).not.toThrow()
  })

  it('preserves leading bot mentions before a merged-forward dump in GROUP_MESSAGE_CREATE', async () => {
    const { bot } = await mount()
    const dump = `<@${SELF_UNION}> [群聊的聊天记录]\n=== 消息 1 ===\n[消息内容] 帮我总结\n[发送者] 小明`
    const message = messageOf(await bot.decodeDispatch(groupMessageFrame(dump)))

    expect(message.mentions.self).toBe(true)
    expect(collection(message.content, 'at').map(el => attrs(el))).toEqual([{ type: 'user', id: SELF_UNION }])
    expect(collection(message.content, 'forward')).toHaveLength(1)
    expect(toText(message.content)).toContain('小明: 帮我总结')
  })

  it('decodes nested merged forwards and caps indentation at FORWARD_INDENT_LIMIT', async () => {
    const { bot } = await mount()
    const levels: string[] = [
      '[顶层聊天记录]',
      '=== 消息 1 ===',
      '[消息内容] [二层聊天记录]',
      '[发送者] Alice',
      '[消息类型] 合并转发消息',
      '[关联消息]',
    ]
    for (let depth = 0; depth <= FORWARD_INDENT_LIMIT + 1; depth += 1) {
      const pad = '    '.repeat(depth)
      const bodyPad = '    '.repeat(depth + 1)
      levels.push(`${pad}--- 第1条 ---`)
      if (depth < FORWARD_INDENT_LIMIT + 1) {
        levels.push(`${bodyPad}[消息内容] [第${depth + 3}层聊天记录]`)
        levels.push(`${bodyPad}[发送者] User${depth}`)
        levels.push(`${bodyPad}[消息类型] 合并转发消息`)
        levels.push(`${bodyPad}[关联消息]`)
      } else {
        levels.push(`${bodyPad}[消息内容] 最深层消息`)
        levels.push(`${bodyPad}[发送者] Leaf`)
      }
    }

    const message = messageOf(await bot.decodeDispatch(groupMessageFrame(levels.join('\n'))))
    const forwards = collection(message.content, 'forward')
    expect(forwards).toHaveLength(1)
    const rendered = toText(forwards[0]!)
    expect(rendered).toContain('[合并转发: 二层聊天记录]')
    const leafLine = rendered.split('\n').find(line => line.includes('Leaf: 最深层消息'))
    expect(leafLine).toBe(`${'  '.repeat(FORWARD_INDENT_LIMIT)}Leaf: 最深层消息`)
  })

  it('handles msg_elements message_type 102 with content, deduplicating content-only mirrors and keeping bare refs', async () => {
    const { bot } = await mount()

    // Case 1: content already has the dump and msg_elements[0] is a bare 102 mirror carrying the id.
    const mirrored = messageOf(await bot.decodeDispatch(groupMessageFrame(
      '[群聊的聊天记录]\n=== 消息 1 ===\n[消息内容] hello\n[发送者] A',
      { msg_elements: [{ message_type: 102, msg_idx: 'REFIDX_102_ID' }] },
    )))
    expect(collection(mirrored.content, 'forward')).toHaveLength(1)
    expect(attrs(collection(mirrored.content, 'forward')[0]).id).toBe('REFIDX_102_ID')

    // Case 2: dump carried inside msg_elements[message_type=102].content without title line.
    const inElem = messageOf(await bot.decodeDispatch(groupMessageFrame(' ', {
      msg_elements: [{
        message_type: 102,
        msg_idx: 'REFIDX_102_BODY',
        content: '=== 消息 1 ===\n[消息内容] 从 element 解码\n[发送者] B',
      }],
    })))
    const fwds = collection(inElem.content, 'forward')
    expect(fwds).toHaveLength(1)
    expect(attrs(fwds[0]).id).toBe('REFIDX_102_BODY')
    expect(toText(fwds[0]!)).toContain('B: 从 element 解码')

    // Case 3: bare message_type 102 with no dump content falls back to an empty <forward id>.
    const bare = messageOf(await bot.decodeDispatch(groupMessageFrame(' ', {
      msg_elements: [{ message_type: 102, msg_idx: 'REFIDX_102_BARE' }],
    })))
    expect(collection(bare.content, 'forward')).toHaveLength(1)
    expect(collection(bare.content, 'forward')[0]!.children).toHaveLength(0)
    expect(attrs(collection(bare.content, 'forward')[0]).id).toBe('REFIDX_102_BARE')
  })

  it('decodes quoted merged forwards into <forward> while keeping single quoted reply chains as phrasing', async () => {
    const { bot } = await mount()

    // Fixture `group-at-message-quote.json`: multi-entry titleless quoted 聊天记录 → <forward>.
    const fixtureFile = new URL('./fixtures/group-at-message-quote.json', import.meta.url)
    const fixture = JSON.parse(readFileSync(fixtureFile, 'utf8')) as GatewayDispatch
    const quotedFixtureMsg = messageOf(await bot.decodeDispatch(fixture))
    const quoteFwds = collection(quotedFixtureMsg.quote!.content!, 'forward')
    expect(quoteFwds).toHaveLength(1)
    expect(attrs(quoteFwds[0]).id).toBe('TMP_bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb')
    expect(toText(quoteFwds[0]!)).toContain('今天的学习计划已完成')

    // Quoted reply-to-a-merged-forward wrapper (`[消息内容] [群聊的聊天记录]` + `[关联消息]`) → unwrapped <forward>.
    const quotedForwardReply = messageOf(await bot.decodeDispatch(groupMessageFrame('看看这个', {
      message_scene: { ext: ['ref_msg_idx=TMP_QUOTED_FWD'] },
      msg_elements: [{
        message_type: 103,
        content: [
          '=== 消息 1 ===',
          '[消息内容] [群聊的聊天记录]',
          '[消息类型] 引用消息',
          '[关联消息]',
          '--- 第1条 ---',
          '    [消息内容] 内部消息',
          '    [发送者] QQ用户',
          '--- 第2条 ---',
          '    [发送者] QQ用户',
          '    [附件1] 类型:图片 文件名:pic.jpg 尺寸:200x200 大小:10KB URL:https://example.com/pic.jpg',
        ].join('\n'),
      }],
    })))
    const unwrappedFwds = collection(quotedForwardReply.quote!.content!, 'forward')
    expect(unwrappedFwds).toHaveLength(1)
    expect(collection(unwrappedFwds[0]!, 'img')).toHaveLength(1)
    expect(toText(unwrappedFwds[0]!)).toContain('[群聊的聊天记录]')
    expect(toText(unwrappedFwds[0]!)).toContain('QQ用户: 内部消息')

    // Single quoted reply chain (`=== 消息 1 ===` + `[消息类型] 引用消息` + nested `--- 第1条 ---`) → phrasing, not <forward>.
    const replyChain = messageOf(await bot.decodeDispatch(groupMessageFrame('同意', {
      message_scene: { ext: ['ref_msg_idx=TMP_REPLY_CHAIN'] },
      msg_elements: [{
        message_type: 103,
        content: [
          '=== 消息 1 ===',
          '[消息内容] 指令留给 LLM 吧',
          '[消息类型] 引用消息',
          '[关联消息]',
          '--- 第1条 ---',
          '    [消息内容] 谁用指令啊',
          '    [消息类型] 引用消息',
        ].join('\n'),
      }],
    })))
    expect(collection(replyChain.quote!.content!, 'forward')).toHaveLength(0)
    expect(toText(replyChain.quote!.content!)).toBe('[回复 谁用指令啊] 指令留给 LLM 吧')
  })
})
