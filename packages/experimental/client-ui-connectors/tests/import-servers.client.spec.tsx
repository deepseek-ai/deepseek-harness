// @vitest-environment jsdom
/**
 * The import dialog lists the servers found in the Codex and Claude Code configuration files, takes the picks with the
 * acknowledgement of the local commands among them, and shows what became of each picked server; the import action
 * opens it.
 */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { bindSnapshotSelector } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { CustomServersState } from '../src/client/custom-servers-store.ts'
import type { ImportPreview, ImportState, OpenImportState } from '../src/client/import-store.ts'
import { ImportServersAction, type ImportServersActionProps } from '../src/client/ImportServersAction.tsx'
import { ImportServersDialog } from '../src/client/ImportServersDialog.tsx'
import { en, type ConnectorsLocaleKey } from '../src/client/locales.ts'
import type { ImportBlock, ImportItem, ImportResult, ImportSource } from '../src/types.ts'

afterEach(cleanup)

const t = ((key: ConnectorsLocaleKey, params?: Record<string, string>): string =>
  Object.entries(params ?? {}).reduce<string>((text, [name, value]) => text.replaceAll(`{${name}}`, value), en[key])) as ImportServersActionProps['t']

const CODEX_PATH = '/home/u/.codex/config.toml'
const CLAUDE_PATH = '/home/u/.claude.json'

const remote = (name: string, change: Partial<ImportItem> = {}): ImportItem => ({
  id: `id:${name}`, digest: `digest:${name}`, name, transport: 'streamable-http', target: `https://${name}.example/mcp`,
  keys: [], notes: [], references: [], ...change,
})
const local = (name: string, change: Partial<ImportItem> = {}): ImportItem =>
  remote(name, { transport: 'stdio', target: `npx ${name}`, ...change })
const blocked = (name: string, block: ImportBlock, change: Partial<ImportItem> = {}): ImportItem =>
  remote(name, { blocked: block, ...change })
const codex = (...servers: ImportItem[]): ImportSource => ({ kind: 'codex', path: CODEX_PATH, state: 'read', servers })
const claude = (...servers: ImportItem[]): ImportSource => ({ kind: 'claude-code', path: CLAUDE_PATH, state: 'read', servers })
const preview = (sources: readonly ImportSource[], change: Partial<ImportPreview> = {}): ImportPreview =>
  ({ phase: 'preview', scan: 1, sources, stale: false, importing: false, failure: undefined, ...change })

function renderDialog(state: OpenImportState) {
  const onRetry = vi.fn(), onImport = vi.fn(), onClose = vi.fn()
  const element = (next: OpenImportState) =>
    <ImportServersDialog state={next} t={t} onRetry={onRetry} onImport={onImport} onClose={onClose} />
  const view = render(element(state))
  return { onRetry, onImport, onClose, show: (next: OpenImportState): void => { view.rerender(element(next)) } }
}

type GroupTitle = 'import.codex' | 'import.claudeUser' | 'import.claudeLocal'

const dialog = (): HTMLElement => screen.getByRole('dialog', { name: en['import.title'] })
const group = (title: GroupTitle): HTMLElement => within(dialog()).getByRole('region', { name: en[title] })
const pick = (title: GroupTitle, name: string): HTMLElement => within(group(title)).getByRole('checkbox', { name })
const row = (title: GroupTitle, name: string): HTMLElement => pick(title, name).closest('li') as HTMLElement
const button = (name: string): HTMLElement => within(dialog()).getByRole('button', { name })
const importButton = (count: number): HTMLElement => button(t('import.confirm', { count: String(count) }))
const acknowledgement = (): HTMLElement => within(dialog()).getByRole('checkbox', { name: en['import.acknowledge'] })

describe('ImportServersDialog', () => {
  it('says that it reads the configuration files, and closes from Cancel', () => {
    const { onClose } = renderDialog({ phase: 'scanning' })
    const status = within(dialog()).getByRole('status')
    expect(status.textContent).toBe(en['import.scanning'])
    expect(status.querySelector('[data-state="ongoing"]')).not.toBeNull()
    expect(within(dialog()).queryByRole('checkbox')).toBeNull()
    fireEvent.click(button(en['form.cancel']))
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('reports a scan the Host refused with a retry', () => {
    const { onRetry, onClose } = renderDialog({ phase: 'failed', message: 'The profile is read-only.', stale: false })
    const alert = within(dialog()).getByRole('alert')
    expect(alert.textContent).toContain(t('import.scanFailed', { message: 'The profile is read-only.' }))
    fireEvent.click(within(alert).getByRole('button', { name: en.retry }))
    expect(onRetry).toHaveBeenCalledOnce()
    // The card's close button and the footer's.
    for (const close of within(dialog()).getAllByRole('button', { name: en.close })) fireEvent.click(close)
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  it('lists the servers under their source with its file, and the local-scope servers of Claude Code under their projects', () => {
    renderDialog(preview([
      codex(remote('docs')),
      claude(local('files'), remote('wiki', { project: '/work/site' }), local('build', { project: '/work/site' }), remote('api', { project: '/work/api' })),
    ]))
    expect(within(dialog()).getAllByRole('region').map(region => region.getAttribute('aria-label'))).toEqual([
      en['import.codex'], en['import.claudeUser'], en['import.claudeLocal'],
    ])
    expect(within(group('import.codex')).getByRole('heading', { level: 3 }).textContent).toBe(en['import.codex'])
    expect(within(group('import.codex')).getByText(CODEX_PATH)).toBeTruthy()
    expect(within(group('import.codex')).getAllByRole('checkbox')).toHaveLength(1)
    expect(within(group('import.claudeUser')).getByText(CLAUDE_PATH)).toBeTruthy()
    expect(within(group('import.claudeUser')).getAllByRole('checkbox')).toHaveLength(1)
    expect(pick('import.claudeUser', 'files')).toBeTruthy()

    const projects = group('import.claudeLocal')
    expect(within(projects).queryByText(CLAUDE_PATH)).toBeNull()
    expect(within(projects).getByText(en['import.localNote'])).toBeTruthy()
    const headings = within(projects).getAllByRole('heading', { level: 4 })
    expect(headings.map(heading => heading.textContent)).toEqual(['/work/site', '/work/api'])
    const names = (heading: HTMLElement | undefined): (string | null)[] =>
      within(heading?.parentElement as HTMLElement).getAllByRole('checkbox').map(box => box.closest('label')?.textContent ?? null)
    expect(names(headings[0])).toEqual(['wiki', 'build'])
    expect(names(headings[1])).toEqual(['api'])
  })

  it('says in a source\'s place that its file is missing, unreadable, or holds no server', () => {
    const { show } = renderDialog(preview([
      { kind: 'codex', path: CODEX_PATH, state: 'missing' },
      { kind: 'claude-code', path: CLAUDE_PATH, state: 'unreadable', reason: 'access' },
    ]))
    expect(within(group('import.codex')).getByText(CODEX_PATH)).toBeTruthy()
    expect(within(group('import.codex')).getByText(en['import.file.missing'])).toBeTruthy()
    expect(within(group('import.claudeUser')).getByText(en['import.file.access'])).toBeTruthy()
    expect(within(dialog()).queryByRole('region', { name: en['import.claudeLocal'] })).toBeNull()
    expect(within(dialog()).queryByRole('checkbox')).toBeNull()
    // Without a server to import, the dialog only closes.
    expect(within(dialog()).queryByRole('button', { name: en['form.cancel'] })).toBeNull()
    expect(within(dialog()).getAllByRole('button', { name: en.close })).toHaveLength(2)

    show(preview([
      { kind: 'codex', path: CODEX_PATH, state: 'unreadable', reason: 'syntax' },
      claude(remote('wiki', { project: '/work/site' })),
    ]))
    expect(within(group('import.codex')).getByText(en['import.file.syntax'])).toBeTruthy()
    // The file holds servers, though none in the user scope.
    expect(within(group('import.claudeUser')).getByText(en['import.file.empty'])).toBeTruthy()
    expect(pick('import.claudeLocal', 'wiki')).toBeTruthy()

    show(preview([codex(), claude()]))
    expect(within(group('import.codex')).getByText(en['import.file.empty'])).toBeTruthy()
    expect(within(group('import.claudeUser')).getByText(en['import.file.empty'])).toBeTruthy()
  })

  it('starts with each importable server picked, except a local-scope one, one switched off in its source, and a later one of a taken name', () => {
    const { onImport } = renderDialog(preview([
      codex(remote('docs'), remote('paused', { notes: ['disabled'] }), blocked('node_repl', { kind: 'app-entry' }), remote('search')),
      claude(remote('Docs'), remote('wiki', { project: '/work/site' })),
    ]))
    expect(pick('import.codex', 'docs')).toHaveProperty('checked', true)
    expect(pick('import.codex', 'search')).toHaveProperty('checked', true)
    expect(pick('import.codex', 'paused')).toHaveProperty('checked', false)
    expect(pick('import.codex', 'paused')).toHaveProperty('disabled', false)
    expect(pick('import.codex', 'node_repl')).toHaveProperty('checked', false)
    expect(pick('import.codex', 'node_repl')).toHaveProperty('disabled', true)
    expect(pick('import.claudeUser', 'Docs')).toHaveProperty('checked', false)
    expect(pick('import.claudeLocal', 'wiki')).toHaveProperty('checked', false)
    // Only the two servers of one name say so.
    expect(within(dialog()).getAllByText(en['import.sameName'])).toHaveLength(2)
    expect(within(row('import.codex', 'docs')).getByText(en['import.sameName'])).toBeTruthy()
    expect(within(row('import.claudeUser', 'Docs')).getByText(en['import.sameName'])).toBeTruthy()

    fireEvent.click(importButton(2))
    expect(onImport).toHaveBeenCalledExactlyOnceWith([{ id: 'id:docs', digest: 'digest:docs' }, { id: 'id:search', digest: 'digest:search' }])
  })

  it('takes one pick among the servers of one name, and imports the picks in the list\'s order', () => {
    const { onImport } = renderDialog(preview([
      codex(remote('docs'), remote('search')),
      claude(remote('Docs'), remote('docs', { id: 'id:site-docs', project: '/work/site' }), remote('wiki', { project: '/work/site' })),
    ]))
    fireEvent.click(pick('import.claudeLocal', 'docs'))
    expect(pick('import.codex', 'docs')).toHaveProperty('checked', false)
    expect(pick('import.claudeUser', 'Docs')).toHaveProperty('checked', false)
    expect(pick('import.claudeLocal', 'docs')).toHaveProperty('checked', true)
    fireEvent.click(pick('import.claudeUser', 'Docs'))
    expect(pick('import.claudeLocal', 'docs')).toHaveProperty('checked', false)
    expect(pick('import.claudeUser', 'Docs')).toHaveProperty('checked', true)
    fireEvent.click(pick('import.claudeLocal', 'wiki'))
    fireEvent.click(pick('import.codex', 'search'))
    expect(pick('import.codex', 'search')).toHaveProperty('checked', false)

    fireEvent.click(importButton(2))
    expect(onImport).toHaveBeenCalledExactlyOnceWith([{ id: 'id:Docs', digest: 'digest:Docs' }, { id: 'id:wiki', digest: 'digest:wiki' }])
  })

  it('imports nothing while no server is picked', () => {
    const { onImport } = renderDialog(preview([codex(remote('docs'))]))
    fireEvent.click(pick('import.codex', 'docs'))
    expect(importButton(0)).toHaveProperty('disabled', true)
    fireEvent.click(importButton(0))
    expect(onImport).not.toHaveBeenCalled()
    fireEvent.click(pick('import.codex', 'docs'))
    expect(importButton(1)).toHaveProperty('disabled', false)
  })

  it('waits for the acknowledgement while a local command is picked, and asks for it again once another one is picked', () => {
    const { onImport } = renderDialog(preview([
      codex(remote('docs'), local('files'), local('tools', { notes: ['disabled'] }), remote('search', { notes: ['disabled'] })),
    ]))
    expect(within(dialog()).getByText(en['import.risk'])).toBeTruthy()
    expect(acknowledgement()).toHaveProperty('checked', false)
    expect(importButton(2)).toHaveProperty('disabled', true)
    fireEvent.click(acknowledgement())
    expect(importButton(2)).toHaveProperty('disabled', false)

    // Another remote server keeps the acknowledgement; another local command does not.
    fireEvent.click(pick('import.codex', 'search'))
    expect(acknowledgement()).toHaveProperty('checked', true)
    fireEvent.click(pick('import.codex', 'tools'))
    expect(acknowledgement()).toHaveProperty('checked', false)
    expect(importButton(4)).toHaveProperty('disabled', true)
    fireEvent.click(acknowledgement())
    fireEvent.click(pick('import.codex', 'tools'))
    expect(acknowledgement()).toHaveProperty('checked', true)
    fireEvent.click(acknowledgement())
    expect(importButton(3)).toHaveProperty('disabled', true)

    // Without a picked local command there is nothing to acknowledge.
    fireEvent.click(pick('import.codex', 'files'))
    expect(within(dialog()).queryByText(en['import.risk'])).toBeNull()
    expect(within(dialog()).queryByRole('checkbox', { name: en['import.acknowledge'] })).toBeNull()
    fireEvent.click(importButton(2))
    expect(onImport).toHaveBeenCalledExactlyOnceWith([{ id: 'id:docs', digest: 'digest:docs' }, { id: 'id:search', digest: 'digest:search' }])

    fireEvent.click(pick('import.codex', 'files'))
    expect(acknowledgement()).toHaveProperty('checked', false)
    fireEvent.click(acknowledgement())
    fireEvent.click(importButton(3))
    expect(onImport).toHaveBeenLastCalledWith([
      { id: 'id:docs', digest: 'digest:docs' }, { id: 'id:files', digest: 'digest:files' }, { id: 'id:search', digest: 'digest:search' },
    ])
  })

  it('shows what each server connects to, its header or variable names, what the import does with it, and the references without a value', () => {
    renderDialog(preview([codex(
      remote('docs', {
        keys: ['Authorization', 'X-Team'], notes: ['probe', 'oauth', 'client-id'],
        references: [
          { name: 'DOCS_TOKEN', configured: true, fillable: true }, { name: 'MCP_DOCS_X_TEAM', configured: false, fillable: true },
          { name: 'TEAM_ID', configured: false, fillable: false },
        ],
      }),
      local('files', { keys: ['API_KEY'], notes: ['disabled'] }),
      remote('plain'),
    )]))
    const docs = row('import.codex', 'docs')
    expect(Array.from(docs.querySelectorAll('p'), line => line.textContent)).toEqual([
      'https://docs.example/mcp', t('import.headers', { names: 'Authorization, X-Team' }),
      en['import.note.probe'], en['import.note.oauth'], en['import.note.client-id'],
      t('import.reference.fillable', { name: 'MCP_DOCS_X_TEAM' }), t('import.reference.environment', { name: 'TEAM_ID' }),
    ])
    expect(Array.from(row('import.codex', 'files').querySelectorAll('p'), line => line.textContent)).toEqual([
      'npx files', t('import.env', { names: 'API_KEY' }), en['import.note.disabled'],
    ])
    expect(Array.from(row('import.codex', 'plain').querySelectorAll('p'), line => line.textContent)).toEqual(['https://plain.example/mcp'])
  })

  it('says why a server cannot be imported, and offers no pick for it', () => {
    const blocks: readonly ImportBlock[] = [
      { kind: 'app-entry' }, { kind: 'client-secret' }, { kind: 'template' }, { kind: 'directory' }, { kind: 'schema' },
      { kind: 'transport', detail: 'ws' }, { kind: 'helper', detail: 'headersHelper' }, { kind: 'auth', detail: 'chatgpt' },
      { kind: 'environment', detail: 'remote-1' }, { kind: 'entry', detail: 'url' }, { kind: 'name-taken', detail: 'docs' },
      { kind: 'foreign-ref', detail: 'MCP_WIKI_TOKEN' },
    ]
    const { onClose } = renderDialog(preview([codex(
      ...blocks.map(block => blocked(block.kind, block)),
      blocked('socket', { kind: 'transport', detail: 'ws' }, { transport: undefined, target: '' }),
      blocked('draft', { kind: 'draft', problems: ['name-invalid', 'row-key-duplicate'] }, { keys: ['X-Team'], notes: ['probe'] }),
    )]))
    for (const block of blocks) {
      expect(Array.from(row('import.codex', block.kind).querySelectorAll('p'), line => line.textContent)).toEqual([
        `https://${block.kind}.example/mcp`, t(`import.blocked.${block.kind}`, 'detail' in block ? { detail: block.detail } : {}),
      ])
      expect(pick('import.codex', block.kind)).toHaveProperty('disabled', true)
    }
    // An entry the import cannot read shows only the reason.
    expect(Array.from(row('import.codex', 'socket').querySelectorAll('p'), line => line.textContent)).toEqual([
      'The ws connection type isn’t supported.',
    ])
    // A blocked server shows its problems in place of what an import would do with it.
    const draft = row('import.codex', 'draft')
    expect(Array.from(draft.querySelectorAll('p'), line => line.textContent)).toEqual([
      'https://draft.example/mcp', t('import.headers', { names: 'X-Team' }), en['import.blocked.draft'],
    ])
    expect(within(draft).getAllByRole('listitem').map(problem => problem.textContent)).toEqual([
      en['problem.name-invalid'], en['problem.row-key-duplicate'],
    ])

    expect(within(dialog()).queryByRole('button', { name: en['form.cancel'] })).toBeNull()
    expect(within(dialog()).queryByText(en['import.risk'])).toBeNull()
    const [, footerClose] = within(dialog()).getAllByRole('button', { name: en.close })
    fireEvent.click(footerClose as HTMLElement)
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('says that the list was read again, and that the Host refused an import', () => {
    const sources = [codex(remote('docs'))]
    const { show } = renderDialog(preview(sources, { stale: true }))
    expect(within(dialog()).getAllByRole('alert').map(alert => alert.textContent)).toEqual([en['import.stale']])
    show(preview(sources, { failure: 'The configuration file changed.' }))
    expect(within(dialog()).getAllByRole('alert').map(alert => alert.textContent)).toEqual([
      t('import.refused', { message: 'The configuration file changed.' }),
    ])
    show(preview(sources))
    expect(within(dialog()).queryByRole('alert')).toBeNull()
  })

  it('keeps the picks of a list through its import, and starts from the picks of a list read later', () => {
    const sources = [codex(remote('docs'), local('files'), remote('search'))]
    const { show } = renderDialog(preview(sources))
    fireEvent.click(pick('import.codex', 'search'))
    fireEvent.click(acknowledgement())

    show(preview(sources, { importing: true }))
    expect(pick('import.codex', 'search')).toHaveProperty('checked', false)
    expect(acknowledgement()).toHaveProperty('checked', true)
    for (const box of within(dialog()).getAllByRole('checkbox')) expect(box).toHaveProperty('disabled', true)
    expect(button(en['form.cancel'])).toHaveProperty('disabled', true)
    const running = button(en['import.importing'])
    expect(running).toHaveProperty('disabled', true)
    expect(running.getAttribute('aria-busy')).toBe('true')
    expect(running.querySelector('[data-state="ongoing"]')).not.toBeNull()

    show(preview(sources, { failure: 'The configuration file changed.' }))
    expect(pick('import.codex', 'search')).toHaveProperty('checked', false)
    expect(importButton(2).getAttribute('aria-busy')).toBe('false')
    expect(importButton(2)).toHaveProperty('disabled', false)

    show(preview(sources, { scan: 2, stale: true }))
    expect(pick('import.codex', 'search')).toHaveProperty('checked', true)
    expect(acknowledgement()).toHaveProperty('checked', false)
    expect(importButton(3)).toHaveProperty('disabled', true)
  })

  it('shows what became of each picked server once the import is done', () => {
    const sources = [
      codex(remote('docs'), remote('account'), remote('quiet'), remote('static'), remote('unpicked')),
      claude(local('files'), remote('wiki', { project: '/work/site' }), local('tools')),
    ]
    const results: readonly ImportResult[] = [
      { id: 'id:tools', status: 'skipped' }, { id: 'id:docs', status: 'imported' }, { id: 'id:account', status: 'sign-in' },
      { id: 'id:quiet', status: 'unconfirmed' }, { id: 'id:static', status: 'sign-in-unavailable' },
      { id: 'id:files', status: 'missing-value', references: ['API_KEY', 'TEAM_ID'] },
      { id: 'id:wiki', status: 'failed', message: 'The credentials file is read-only.' },
    ]
    const { onClose } = renderDialog({ phase: 'done', sources, results })
    expect(within(dialog()).queryByRole('checkbox')).toBeNull()
    expect(within(dialog()).getAllByRole('listitem').map(line => [line.querySelector('[data-state]')?.getAttribute('data-state'), line.textContent])).toEqual([
      ['done', `docs${en['import.outcome.imported']}`],
      ['warning', `account${en['import.outcome.sign-in']}`],
      ['warning', `quiet${en['import.outcome.unconfirmed']}`],
      ['warning', `static${en['import.outcome.sign-in-unavailable']}`],
      ['warning', `files${t('import.outcome.missing-value', { references: 'API_KEY, TEAM_ID' })}`],
      ['idle', `tools${en['import.outcome.skipped']}`],
      ['error', `wiki${t('import.outcome.failed', { message: 'The credentials file is read-only.' })}`],
    ])
    fireEvent.click(button(en['import.done']))
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('moves focus to Done, which the outcomes describe, once the results take the place of the focused Import button', () => {
    const sources = [codex(remote('docs'), remote('search'))]
    const { show } = renderDialog(preview(sources))
    importButton(2).focus()
    show(preview(sources, { importing: true }))
    show({ phase: 'done', sources, results: [{ id: 'id:docs', status: 'imported' }, { id: 'id:search', status: 'skipped' }] })
    const done = button(en['import.done'])
    expect(document.activeElement).toBe(done)
    expect(document.getElementById(done.getAttribute('aria-describedby') ?? '')?.textContent)
      .toBe(`docs${en['import.outcome.imported']}search${en['import.outcome.skipped']}`)
  })

  it('moves focus to the dialog once a phase removes the focused control, and leaves focus that stays in the dialog', () => {
    const sources = [codex(remote('docs'))]
    const { show } = renderDialog({ phase: 'failed', message: 'The profile is read-only.', stale: false })
    button(en.retry).focus()
    show({ phase: 'scanning' })
    expect(document.activeElement).toBe(dialog())
    show(preview(sources))
    expect(document.activeElement).toBe(dialog())

    const [cardClose] = within(dialog()).getAllByRole('button', { name: en.close })
    cardClose?.focus()
    show({ phase: 'done', sources, results: [{ id: 'id:docs', status: 'imported' }] })
    expect(document.activeElement).toBe(cardClose)
  })
})

const READY: CustomServersState = { status: 'ready', revision: 'r1', servers: [], saving: false, failure: undefined, probes: {} }

function renderAction(status: CustomServersState['status'], phase: ImportState = { phase: 'closed' }) {
  const customServers = createSnapshotStore<CustomServersState>({ ...READY, status })
  const imports = createSnapshotStore<ImportState>(phase)
  const actions = { openImport: vi.fn(), retryScan: vi.fn(), importPicked: vi.fn(), closeImport: vi.fn() }
  const props = {
    t, setView: vi.fn(), ...actions, useCustomServers: bindSnapshotSelector(customServers), useImports: bindSnapshotSelector(imports),
  } as ImportServersActionProps
  const view = render(<ImportServersAction {...props} />)
  return {
    actions, view,
    setStatus: (next: CustomServersState['status']): void => { act(() => { customServers.set({ ...READY, status: next }) }) },
    show: (next: ImportState): void => { act(() => { imports.set(next) }) },
  }
}

describe('ImportServersAction', () => {
  it('opens the import from its button, before the servers are read as well, and shows the dialog until it is closed', () => {
    const { actions, show } = renderAction('idle')
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en['import.action'] }))
    expect(actions.openImport).toHaveBeenCalledOnce()

    show({ phase: 'failed', message: 'The profile is read-only.', stale: false })
    fireEvent.click(button(en.retry))
    expect(actions.retryScan).toHaveBeenCalledOnce()
    show(preview([codex(remote('docs'))]))
    fireEvent.click(importButton(1))
    expect(actions.importPicked).toHaveBeenCalledExactlyOnceWith([{ id: 'id:docs', digest: 'digest:docs' }])
    fireEvent.click(button(en['form.cancel']))
    expect(actions.closeImport).toHaveBeenCalledOnce()
    // The button stays behind the open dialog.
    expect(screen.getByRole('button', { name: en['import.action'], hidden: true })).toBeTruthy()

    show({ phase: 'closed' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByRole('button', { name: en['import.action'] })).toBeTruthy()
  })

  it('shows nothing while the profile cannot hold custom servers', () => {
    const { view, setStatus } = renderAction('unavailable', { phase: 'scanning' })
    expect(view.container.innerHTML).toBe('')
    expect(screen.queryByRole('dialog')).toBeNull()
    setStatus('ready')
    expect(screen.getByRole('button', { name: en['import.action'], hidden: true })).toBeTruthy()
    expect(dialog()).toBeTruthy()
  })
})
