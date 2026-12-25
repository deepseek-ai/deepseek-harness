/** Slot operations in the Client face, including signatures exposed only after generic instantiation. */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { WorkspaceAnalyzer } from '@deepseek-ai/dsh-typert-generator'
import { emptyWorkspace, useMemoryWorkspaces } from '../../generator/tests/type-model-workspace.ts'
import { API_EXPORT_ENTRIES } from '../src/api-export/index.ts'
import { apiProjection } from '../src/source-facts.ts'

vi.mock('node:fs', async (original) => {
  const { memoryFileSystem } = await import('../../generator/tests/type-model-workspace.ts')
  return memoryFileSystem(await original<typeof import('node:fs')>())
})
useMemoryWorkspaces()

function scan(source: string) {
  const root = emptyWorkspace('slot-roles')
  const pkg = 'packages/typert/api-extractor'
  const entry = join(root, API_EXPORT_ENTRIES.client)
  mkdirSync(dirname(entry), { recursive: true })
  writeFileSync(join(root, 'tsconfig.client.json'), JSON.stringify({ files: [], references: [{ path: `./${pkg}` }] }))
  writeFileSync(join(root, pkg, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true, types: [] }, include: ['src'] }))
  writeFileSync(join(root, pkg, 'package.json'), JSON.stringify({ name: '@fixture/slots', exports: './src/api-export/client.ts' }))
  writeFileSync(entry, source)
  const [facts] = new WorkspaceAnalyzer({ root, faces: ['client'], checkDiagnostics: false })
    .analyzeSources(apiProjection)
  return facts?.uses.map(use => use.marks?.map(mark => [mark.role, mark.key]) ?? [])
}

it('marks the registration and render call signatures but not sibling methods, callbacks or disposers', () => {
  const marks = scan(`
    interface RegisterFactory {
      (options: { name: string }, component: (name: string) => void): () => void
      inspect(options: { name: string }): void
    }
    type RenderFactorySlot = (name: string, child: (name: string) => void) => void
    interface SlotCore { register(options: { name: string }): void }
    interface Render { (key: string): void }
    interface RenderProps extends Render { inspect(key: string): void }
    export type { RegisterFactory as SLOT_REGISTER_FACTORY, RenderFactorySlot as SLOT_RENDER_FACTORY,
      RenderProps as SLOT_RENDER, SlotCore as SLOT_CORE }
    declare const register: RegisterFactory, render: RenderFactorySlot, core: SlotCore
    core.register({ name: 'main' })
    const dispose = register({ name: 'item' }, () => {})
    dispose()
    register.inspect({ name: 'unrelated' })
    render('entry', () => {})
    declare const component: Parameters<RegisterFactory>[1], child: Parameters<RenderFactorySlot>[1]
    component('component')
    child('child')
    declare const props: RenderProps
    props('direct')
    props.inspect('unrelated')`)
  expect(marks).toEqual([
    [['register', 'main']], [['registerFactory', 'item']], [], [], [['render', 'entry']], [], [], [['render', 'direct']], [],
  ])
})

it('distinguishes the marked registry from unrelated properties sharing the core method signature', () => {
  const marks = scan(`
    interface Core { register(options: { name: string }): void }
    interface Registry { readonly register: Core['register'] }
    export type { Core as SLOT_CORE, Registry as SLOT_REGISTRY }
    function use(registry: Registry, other: { register: Core['register'] }, cb: Core['register']) {
      registry.register({ name: 'declared' })
      other.register({ name: 'other' })
      cb({ name: 'callback' })
    }`)
  expect(marks).toEqual([[['register', 'declared']], [], []])
})

it('follows conditional render signatures and the selected render members without promoting other props', () => {
  const marks = scan(`
    type RenderSlotFn<S extends string> =
      ([S] extends [never] ? object : { (key: S, child: (key: S) => void): void }) &
      ([Extract<S, 'extra'>] extends [never] ? object : { (key: 'extra'): void })
    type PropsRenderSlots<S extends string> = {
      renderSlot: RenderSlotFn<S>
      inspect(key: S): void
      __renders?: (key: S) => void
    } & ([Extract<S, 'chain'>] extends [never] ? object : { renderSlotChain: (key: S) => void })
    export type { PropsRenderSlots as SLOT_RENDER }
    declare const props: PropsRenderSlots<'plain' | 'extra' | 'chain'>
    props.renderSlot('plain', () => {})
    const { renderSlot, renderSlotChain } = props
    renderSlot('extra')
    renderSlotChain('chain')
    props.inspect('plain')
    props.__renders?.('plain')
    declare const callback: Parameters<RenderSlotFn<'plain'>>[1]
    callback('plain')
    declare const other: { renderSlot(key: string): void }
    other.renderSlot('other')`)
  expect(marks).toEqual([[['render', 'plain']], [['render', 'extra']], [['render', 'chain']], [], [], [], []])
})
