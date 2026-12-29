// @vitest-environment jsdom
/** ToolCallTree-owned root/subcall markers and keyed Tool dispatch. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { bindDisclosure, useDisclosure } from '@deepseek-ai/dsh-client-ui-chat/src/client/chat/use-disclosure.ts'
import { presentationPolicyFor } from '@deepseek-ai/dsh-client-ui-chat/src/client/presentation-policy.ts'
import type { SessionSnapshot } from '@deepseek-ai/dsh-api-session-controller/client'
import type { ToolCallBlock, ToolResultNode } from '@deepseek-ai/dsh-client-ui-chat/client'
import { contextMenuHook, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { zh as commonZh } from '@deepseek-ai/dsh-client-locale/src/locales/zh.ts'
import type { AttachmentId } from '@deepseek-ai/dsh-attachment/types'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ToolCallOwnerProps, ToolTreeProps } from '../src/client/contract/slots.ts'
import { ToolCallTree } from '../src/client/tool/ToolCallTree.tsx'
import { zh } from '@deepseek-ai/dsh-client-ui-conversation/src/client/locales.ts'
import { PartialArguments } from '@deepseek-ai/dsh-util-values'

afterEach(cleanup)

const t: ToolTreeProps['t'] = makeTranslate(zh, commonZh)

const root = (callId: string, call: ToolResultNode['call']): ToolResultNode => ({
  kind: 'tool-result', seq: 3, time: 3_000, callId, call, callTime: 2_000,
  name: call?.name ?? '', args: call === null ? PartialArguments.EMPTY : PartialArguments.fromText(call.argsRaw),
  content: [], isError: false, subCalls: [],
})

/** Read the call identity that the annotation slot's owner props carry. */
function callIdentity(owner: unknown): { callId: string; toolName: string } {
  if (typeof owner === 'object' && owner !== null && 'callId' in owner && 'toolName' in owner
    && typeof owner.callId === 'string' && typeof owner.toolName === 'string') {
    return { callId: owner.callId, toolName: owner.toolName }
  }
  throw new Error('the annotation slot received no call identity')
}

function props(
  block: ToolCallBlock,
  home?: string,
  owners?: ToolCallOwnerProps[],
): ToolTreeProps {
  const snapshot = {} as SessionSnapshot
  const useSession = ((selector: (value: SessionSnapshot) => unknown) => selector(snapshot)) as ToolTreeProps['useSession']
  const renderView = ((_key: string, owner: ToolCallOwnerProps, options?: { fallback?: React.ReactNode }) => {
    owners?.push(owner)
    return options?.fallback ?? null
  }) as unknown as ToolTreeProps['renderSlot']
  const renderSlot: ToolTreeProps['renderSlot'] = (key, owner, options) => {
    if (key !== 'tool.call.annotation') return renderView(key, owner, options)
    const { callId, toolName } = callIdentity(owner)
    return <span data-testid={`annotation-${callId}`}>{toolName}</span>
  }
  const fixture: Partial<ToolTreeProps> = {
    useDisclosure,
    useTurnData: () => undefined,
    usePresentation: selector => selector(presentationPolicyFor('detailed')),
    useSession,
    renderSlot,
    node: {
      key: `tool:${block.callId}`,
      kind: 'tool-call',
      id: block.callId,
      target: 'chat',
      anchorSeq: 'seq' in block ? block.seq : 0,
      location: { kind: 'session' },
      visibility: 'visible',
      data: { root: block },
    },
    openFile: vi.fn(),
    inspectCall: vi.fn(),
    forkAt: vi.fn(),
    loadImage: vi.fn(() => Promise.reject(new Error('not used'))),
    useContextMenu: contextMenuHook(),
    sessionId: 'original' as ToolTreeProps['sessionId'],
    resolveFilePath: path => path,
    useHostInfo: ((selector: (info: { home: string | undefined }) => unknown) => selector({ home })) as ToolTreeProps['useHostInfo'],
    t,
  }
  return fixture as ToolTreeProps
}

/** Open every collapsed program call, outermost first. */
function openProgramCalls(container: HTMLElement): void {
  for (;;) {
    const collapsed = container.querySelector('[data-program-call] > div > [data-disclosure-header] > [aria-expanded="false"]')
    if (collapsed === null) return
    fireEvent.click(collapsed)
  }
}

describe('ToolCallTree', () => {
  it('binds root and nested fallback files without a Markdown provider', () => {
    const block = { ...root('parent', { name: 'read', argsRaw: '{"file_path":"parent.ts"}' }),
      subCalls: [root('child', { name: 'read', argsRaw: '{"file_path":"child.ts"}' })] }
    const opened = vi.fn()
    const input = props(block)
    let directory = '/old'
    const view = render(<ToolCallTree {...input}
      useContextMenu={contextMenuHook(opened)} resolveFilePath={path => `${directory}/${path}`} />)
    directory = '/current'
    fireEvent.contextMenu(view.getByRole('button', { name: 'parent.ts' }), { clientX: 12, clientY: 34 })
    fireEvent.keyDown(view.getByRole('button', { name: 'child.ts' }), { key: 'F10', shiftKey: true })
    expect(opened.mock.calls).toEqual([
      [{ kind: 'file', value: { sessionId: 'original', path: '/current/parent.ts' } }, { x: 12, y: 34 }],
      [{ kind: 'file', value: { sessionId: 'original', path: '/current/child.ts' } }, { x: 0, y: 0 }],
    ])
    expect(input.openFile).not.toHaveBeenCalled()
    expect(view.container.querySelector('[aria-expanded="true"]')).toBeNull()
  })

  it('dispatches no toolview for a collapsed program call', () => {
    const owners: ToolCallOwnerProps[] = []
    const block = {
      ...root('parent', { name: 'run_code', argsRaw: '{"code":"return 1"}' }),
      subCalls: [root('child', { name: 'custom_child', argsRaw: '{}' })],
    }
    const view = render(<ToolCallTree {...props(block, undefined, owners)} />)
    expect(owners).toEqual([])
    expect(view.container.querySelector('[data-chat-call-id="child"]')).toBeNull()
    openProgramCalls(view.container)
    expect(owners.map(owner => owner.callId)).toEqual(['parent', 'child'])
  })

  it('dispatches only the parent and changed child among 24 sibling calls', () => {
    const children = Array.from({ length: 24 }, (_, index) => root(`child-${index}`, { name: 'custom_child', argsRaw: '{}' }))
    const block = { ...root('parent', { name: 'custom_parent', argsRaw: '{}' }), subCalls: children }
    const owners: ToolCallOwnerProps[] = []
    const initial = props(block, undefined, owners)
    const view = render(<ToolCallTree {...initial} />)
    expect(owners).toHaveLength(25)
    expect(view.container.querySelector('[data-subcalls-omitted]')).toBeNull()
    owners.length = 0
    const changed = { ...children[21]!, isError: true }
    const next = { ...block, subCalls: children.map((child, index) => index === 21 ? changed : child) }
    view.rerender(<ToolCallTree {...initial} node={{ ...initial.node, data: { root: next } }} />)
    expect(owners.map(owner => owner.callId)).toEqual(['parent', 'child-21'])
  })

  it('dispatches the first 20 of more than 24 sub-calls and keeps listed rows mounted as the list grows', () => {
    const children = Array.from({ length: 27 }, (_, index) => ({
      ...root(`child-${index}`, { name: 'custom_child', argsRaw: '{}' }),
      content: [{ type: 'text' as const, text: `Output ${index}` }],
    }))
    const block = { ...root('parent', { name: 'custom_parent', argsRaw: '{}' }), subCalls: children.slice(0, 25) }
    const owners: ToolCallOwnerProps[] = []
    const initial = props(block, undefined, owners)
    const view = render(<ToolCallTree {...initial} />)
    expect(owners.map(owner => owner.callId)).toEqual(['parent', ...children.slice(0, 20).map(child => child.callId)])
    fireEvent.click(view.container.querySelector('[data-chat-call-id="child-19"] [data-expandable]')!)
    expect(view.getByText('Output 19')).toBeTruthy()

    owners.length = 0
    view.rerender(<ToolCallTree {...initial} node={{ ...initial.node, data: { root: { ...block, subCalls: children } } }} />)
    expect(owners.map(owner => owner.callId)).toEqual(['parent'])
    const listed = [...view.container.querySelectorAll('[data-subcalls] > [data-chat-call-id]')].map(row => row.getAttribute('data-chat-call-id'))
    expect(listed).toEqual(children.slice(0, 20).map(child => child.callId))
    expect(view.container.querySelector('[data-subcalls] > :last-child')?.textContent).toBe('显示更多（已折叠 7 项）')
    expect(view.getByText('Output 19')).toBeTruthy()
  })

  it('dispatches preparation through the existing keyed toolview with no argument fields', () => {
    const owners: ToolCallOwnerProps[] = []
    const view = render(<ToolCallTree {...props({
      phase: 'preparing', args: PartialArguments.EMPTY, callId: 'preparing', name: 'write', turn: 1, step: 1, time: 1, subCalls: [],
    }, undefined, owners)} />)
    expect(owners[0]).toMatchObject({ phase: 'preparing', callId: 'preparing', toolName: 'write' })
    expect(owners[0]?.block).not.toHaveProperty('argsRaw')
    expect(view.container.querySelector('[data-chat-call-id="preparing"] [data-state="preparing"]')).not.toBeNull()
    expect(view.queryByRole('button')).toBeNull()
  })

  it('shows a preparing program call as a header row without a disclosure or toolview', () => {
    const owners: ToolCallOwnerProps[] = []
    const view = render(<ToolCallTree {...props({
      phase: 'preparing', args: PartialArguments.fromText('{"description":"List the no'), callId: 'preparing', name: 'run_code',
      turn: 1, step: 1, time: 1, subCalls: [],
    }, undefined, owners)} />)
    const header = view.container.querySelector('[data-program-call="run_code"][data-state="preparing"] [data-disclosure-row]')
    expect(header?.textContent).toBe('List the no')
    expect(view.queryByRole('button')).toBeNull()
    expect(owners).toEqual([])
  })

  it('forwards one stable disclosure Hook to nested calls and resets only their open state', () => {
    const reset = createSnapshotStore(0)
    const useDisclosure = bindDisclosure(reset)
    const owners: ToolCallOwnerProps[] = []
    const block = {
      ...root('parent', { name: 'custom_parent', argsRaw: '{}' }),
      content: [{ type: 'text' as const, text: 'Parent output' }],
      subCalls: [{
        ...root('child', { name: 'custom_child', argsRaw: '{}' }),
        content: [{ type: 'text' as const, text: 'Child output' }],
      }],
    }
    const view = render(<ToolCallTree {...props(block, undefined, owners)} useDisclosure={useDisclosure} />)
    const rows = [...view.container.querySelectorAll<HTMLElement>('[data-expandable]')]
    expect(rows).toHaveLength(2)
    expect(owners.map(owner => owner.useDisclosure)).toEqual([useDisclosure, useDisclosure])
    const dispatched = [...owners]
    fireEvent.click(rows[0]!)
    fireEvent.click(rows[1]!)
    expect(view.getByText('Parent output')).toBeTruthy()
    expect(view.getByText('Child output')).toBeTruthy()

    act(() => { reset.set(1) })
    expect(view.queryByText('Parent output')).toBeNull()
    expect(view.queryByText('Child output')).toBeNull()
    expect([...view.container.querySelectorAll('[data-expandable]')]).toEqual(rows)
    expect(owners).toEqual(dispatched)
    fireEvent.click(rows[1]!)
    expect(view.getByText('Child output')).toBeTruthy()
    expect(view.queryByText('Parent output')).toBeNull()
  })

  it('closes an open program call when its Turn resets', () => {
    const reset = createSnapshotStore(0)
    const block = {
      ...root('parent', { name: 'run_code', argsRaw: '{"code":"return 1","description":"Count"}' }),
      subCalls: [root('child', { name: 'custom_child', argsRaw: '{}' })],
    }
    const view = render(<ToolCallTree {...props(block)} useDisclosure={bindDisclosure(reset)} />)
    openProgramCalls(view.container)
    expect(view.container.querySelector('[data-chat-call-id="child"]')).not.toBeNull()

    act(() => { reset.set(1) })
    expect(view.container.querySelector('[data-chat-call-id="child"]')).toBeNull()
    expect(view.container.querySelector('[data-program-call] [data-disclosure-row]')?.getAttribute('aria-expanded')).toBe('false')
  })

  it('owns the root marker and the generic fallback for a window-truncated call', () => {
    const block = root('w1', null)
    const view = render(<ToolCallTree {...props(block)} />)
    const row = view.container.querySelector('[data-chat-call-id="w1"]')
    expect(row?.getAttribute('data-chat-anchor-key')).toBe('call:w1')
    expect(view.container.querySelector('[data-variant="others"]')).not.toBeNull()
    expect(view.getByText('w1')).toBeTruthy()
  })

  it('renders a current-ID leaf under its historical-ID parent', () => {
    const owners: ToolCallOwnerProps[] = []
    const leaf = {
      ...root('unrelated:ptc:7', { name: 'read', argsRaw: '{"path":"a.ts"}' }),
      parentCallId: 'parent:code:1',
    }
    const child = {
      ...root('parent:code:1', { name: 'run_code', argsRaw: '{"code":"return 1"}' }),
      parentCallId: 'parent',
      subCalls: [leaf],
    }
    const block = {
      ...root('parent', { name: 'run_code', argsRaw: '{"code":"return 1"}' }),
      subCalls: [child],
    }
    const view = render(<ToolCallTree {...props(block, undefined, owners)} />)
    openProgramCalls(view.container)
    const nests = view.container.querySelectorAll('[data-subcalls]')
    expect(nests[0]?.closest('[data-chat-call-id]')).toBe(view.container.querySelector('[data-chat-call-id="parent"]'))
    expect(nests[1]?.closest('[data-chat-call-id]')).toBe(view.container.querySelector('[data-chat-call-id="parent:code:1"]'))
    expect(view.container.querySelector('[data-chat-call-id="unrelated:ptc:7"]')).not.toBeNull()
    expect(nests).toHaveLength(2)
    expect(owners.map(owner => [owner.callId, owner.block.parentCallId ?? null])).toEqual([
      ['parent', null],
      ['parent:code:1', 'parent'],
      ['unrelated:ptc:7', 'parent:code:1'],
    ])
  })

  it('omits Inspect from tool owners when the target view is unavailable', () => {
    const owners: ToolCallOwnerProps[] = []
    render(<ToolCallTree {...props(root('a', null), undefined, owners)} inspectCall={undefined} />)
    expect(owners[0]?.inspect).toBeUndefined()
  })

  it('dispatches a running call by its wire name and forwards inspect', () => {
    const owners: ToolCallOwnerProps[] = []
    const block: ToolCallBlock = {
      phase: 'start' as const, args: PartialArguments.fromText('{"command":"pwd"}'), callId: 'running', name: 'bash', argsRaw: '{"command":"pwd"}',
      turn: 1, step: 0, time: 1_000, subCalls: [],
    }
    const treeProps = props(block, undefined, owners)
    render(<ToolCallTree {...treeProps} />)

    expect(owners[0]?.toolName).toBe('bash')
    expect(owners[0]?.phase).toBe('start')
    const inspect = owners[0]?.inspect
    expect(inspect).toBeDefined()
    inspect?.()
    expect(treeProps.inspectCall).toHaveBeenCalledExactlyOnceWith('running')
  })

  it('abbreviates a POSIX home path in the generic tool summary', () => {
    const block = root('w1', { name: 'read', argsRaw: '{"path":"/h/docs/a.ts"}' })
    const view = render(<ToolCallTree {...props(block, '/h')} />)
    expect(view.getByText('~/docs/a.ts')).toBeTruthy()
  })

  it('shows the images nested calls read beside a closed program row, outside its toggle', () => {
    const image = (name: string) => ({
      attachmentId: brandString<AttachmentId>(name), mediaType: 'image/png' as const, bytes: 1, width: 1, height: 1, name,
    })
    const read = (name: string, over?: Partial<ToolResultNode>): ToolResultNode => ({
      ...root(name, { name: 'read_image', argsRaw: JSON.stringify({ file_path: name }) }), parentCallId: 'program',
      content: [
        { type: 'text', text: `<path>${name}</path>\n<type>image</type>\n<content>\nimage/png image\n</content>` },
        { type: 'image', attachment: image(name) },
      ],
      ...over,
    })
    const program = (callId: string, subCalls: ToolCallBlock[]): ToolResultNode => ({
      ...root(callId, { name: 'run_code', argsRaw: '{"code":"","description":"Read images"}' }), subCalls,
    })
    const block = program('program', [
      root('list', { name: 'bash', argsRaw: '{"command":"ls"}' }), read('a.png'), read('failed.png', { isError: true }),
      program('inner', [read('b.png')]),
    ])
    const renderFactorySlot = vi.fn((_name: string, _input: object) => <i data-testid="images" />)
    const input = { ...props(block), renderFactorySlot: renderFactorySlot as ToolTreeProps['renderFactorySlot'] }
    const view = render(<ToolCallTree {...input} />)
    expect(renderFactorySlot).toHaveBeenCalledExactlyOnceWith('conversation.images.content', {
      images: [{ attachment: image('a.png') }, { attachment: image('b.png') }],
      loadImage: input.loadImage, align: 'start', inline: true,
    })
    const row = view.container.querySelector('[data-program-call] [data-disclosure-row]')!
    expect(row.contains(view.getByTestId('images'))).toBe(false)
    fireEvent.click(view.getByTestId('images'))
    expect(row.getAttribute('aria-expanded')).toBe('false')

    // Open, the program leaves its images to its own rows; the closed program inside it shows its image.
    renderFactorySlot.mockClear()
    fireEvent.click(row)
    expect(renderFactorySlot.mock.calls.map(([, owner]) => owner)).toEqual([
      { images: [{ attachment: image('b.png') }], loadImage: input.loadImage, align: 'start', inline: true },
    ])

    // A narrow container leaves the thumbnails out beside a failed or interrupted state, which the row must keep whole.
    const besideState = (over: Partial<ToolResultNode>) => {
      const { container } = render(<ToolCallTree {...input} {...{ node: props({ ...block, ...over }).node }} />)
      return container.querySelector('[data-program-call] [data-testid="images"]')!.parentElement!.hasAttribute('data-beside-state')
    }
    expect(besideState({})).toBe(false)
    expect(besideState({ isError: true })).toBe(true)
    expect(besideState({ isError: true, error: { name: 'InterruptedError', code: 'interrupted' } })).toBe(true)
  })

  it('adds the images nested searches found to a closed program row, in call order with the images read', () => {
    const attachment = { attachmentId: brandString<AttachmentId>('a.png'), mediaType: 'image/png' as const, bytes: 1, width: 1, height: 1, name: 'a.png' }
    const read: ToolResultNode = {
      ...root('read', { name: 'read_image', argsRaw: '{"file_path":"a.png"}' }), parentCallId: 'program',
      content: [{ type: 'text', text: '<path>a.png</path>\n<type>image</type>\n<content>\nimage/png image\n</content>' }, { type: 'image', attachment }],
    }
    const search = (callId: string, sources: object[], over?: Partial<ToolResultNode>): ToolResultNode => ({
      ...root(callId, { name: 'web_search', argsRaw: '{"queries":["bridge"],"type":"image"}' }), parentCallId: 'program',
      meta: { truncated: false, sources }, ...over,
    })
    const bridge = { url: 'https://photos.example/bridge', title: 'Bridge', image: { url: 'https://images.example/bridge.jpg', thumbnailUrl: 'https://images.example/bridge.webp' } }
    const block: ToolResultNode = {
      ...root('program', { name: 'run_code', argsRaw: '{"code":"","description":"Find images"}' }),
      subCalls: [
        search('found', [bridge, { url: 'https://docs.example/page', title: 'A page' }]), read,
        search('failed', [bridge], { isError: true }), search('unrecorded', [bridge], { meta: undefined }),
      ],
    }
    const renderFactorySlot = vi.fn((_name: string, _input: object) => <i data-testid="images" />)
    const input = { ...props(block), renderFactorySlot: renderFactorySlot as ToolTreeProps['renderFactorySlot'] }
    render(<ToolCallTree {...input} />)
    expect(renderFactorySlot).toHaveBeenCalledExactlyOnceWith('conversation.images.content', {
      images: [
        { remote: { url: 'https://images.example/bridge.webp', name: 'Bridge', href: 'https://photos.example/bridge' } },
        { attachment },
      ],
      loadImage: input.loadImage, align: 'start', inline: true,
    })
  })

  it('supplies the annotations of each call to the seat of its row, outside the disclosure target', () => {
    const block = {
      ...root('parent', { name: 'custom_parent', argsRaw: '{}' }),
      content: [{ type: 'text' as const, text: 'Parent output' }],
      subCalls: [root('child', { name: 'custom_child', argsRaw: '{}' })],
    }
    const view = render(<ToolCallTree {...props(block)} />)
    for (const [callId, toolName] of [['parent', 'custom_parent'], ['child', 'custom_child']] as const) {
      const annotation = view.getByTestId(`annotation-${callId}`)
      expect(annotation.textContent).toBe(toolName)
      const call = annotation.closest('[data-chat-call-id]')
      expect(call?.getAttribute('data-chat-call-id')).toBe(callId)
      expect(annotation.closest('[data-expandable]')).toBeNull()
    }
    const parent = view.container.querySelector<HTMLElement>('[data-chat-call-id="parent"] [data-expandable]')!
    fireEvent.click(view.getByTestId('annotation-parent'))
    expect(parent.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(parent)
    expect(parent.getAttribute('aria-expanded')).toBe('true')
    expect(view.getByTestId('annotation-parent')).toBeTruthy()
  })

  it('shows a program call\'s annotations on its header row and not on the rows it discloses', () => {
    const block = {
      ...root('program', { name: 'run_code', argsRaw: '{"code":"await tools.read({})","description":"Read a file"}' }),
      subCalls: [root('child', { name: 'custom_child', argsRaw: '{}' })],
    }
    const view = render(<ToolCallTree {...props(block)} />)
    const header = view.container.querySelector('[data-program-call] > div > [data-disclosure-header]')!
    expect(header.contains(view.getByTestId('annotation-program'))).toBe(true)
    expect(view.queryByTestId('annotation-child')).toBeNull()
    openProgramCalls(view.container)
    expect(view.getAllByTestId('annotation-program')).toHaveLength(1)
    expect(header.contains(view.getByTestId('annotation-program'))).toBe(true)
    expect(view.getByTestId('annotation-child').closest('[data-chat-call-id]')?.getAttribute('data-chat-call-id')).toBe('child')
  })

  it('renders an Auto denial generically before keyed slot dispatch', () => {
    const block = {
      ...root('denied', { name: 'skill', argsRaw: '{"name":"deploy"}' }),
      isError: true,
      error: {
        name: 'AutoReviewDeniedError',
        code: 'AUTO_REVIEW_DENIED',
        reason: 'not authorized',
      },
    }
    const renderSlot = vi.fn((key: string) => key === 'tool.call.toolview' ? <div data-testid="keyed-skill" /> : null)
    const view = render(<ToolCallTree {...props(block)} renderSlot={renderSlot as ToolTreeProps['renderSlot']} />)

    expect(renderSlot.mock.calls.map(([key]) => key)).toEqual(['tool.call.annotation'])
    expect(view.queryByTestId('keyed-skill')).toBeNull()
    expect(view.container.querySelector('[data-state="error"]')).not.toBeNull()
    expect(view.getByText('skill · deploy')).toBeTruthy()
  })

  it('renders a call stopped by Auto mode as stopped and keeps its ordinary summary', () => {
    const block = {
      ...root('stopped', { name: 'write', argsRaw: '{"file_path":"/w/a.ts","content":"x"}' }),
      isError: true,
      error: { name: 'AutoReviewStoppedError', code: 'AUTO_REVIEW_STOPPED', reason: 'Call 1: deletes data' },
    }
    const view = render(<ToolCallTree {...props(block)} />)

    expect(view.container.querySelector('[data-state="stopped"]')).not.toBeNull()
    // Only the row's spoken state names the stop; the summary stays the file.
    expect(view.getAllByText('已停止')).toHaveLength(1)
    expect(view.getByText('/w/a.ts')).toBeTruthy()
  })
})
