/**
 * Occupants of two lists other packages fill.
 *
 * The first sidebar header action adds a workspace for a directory it did not pick in the sidebar's directory flow:
 * the one the test names in `data-fixture-workspace-path` of the document element. It reports the outcome of each
 * request in `data-fixture-workspace-added`. The second action does nothing. `data-fixture-header-actions` says how
 * many of the two render a button when the plugin loads: `1` when absent, and an entry beyond that count renders
 * nothing.
 *
 * The workspace control's mark is a name long enough that a narrow row has to shorten it.
 */
window.__ModuleLoader__.load({
  id: '@fixture/workspace-slots',
  factory(require) {
    const { createElement: h } = require('react')
    const { Button, IconGlobeOutlineRegular, Tooltip } = require('@deepseek-ai/dsh-client-ui-primitives')

    const root = document.documentElement
    const shown = () => Number(root.dataset.fixtureHeaderActions ?? '1')

    function AddFixtureWorkspace({ busy, addWorkspace }) {
      if (shown() < 1) return null
      return h(Tooltip, { label: 'Add fixture workspace', side: 'bottom', delayMs: 500, portal: true },
        h(Button, {
          'aria-label': 'Add fixture workspace',
          'disabled': busy,
          'onClick': () => {
            void addWorkspace(root.dataset.fixtureWorkspacePath).then((added) => {
              root.dataset.fixtureWorkspaceAdded = String(added)
            })
          },
        }, h(IconGlobeOutlineRegular, { size: 16 })))
    }

    function SecondFixtureAction({ busy }) {
      if (shown() < 2) return null
      return h(Tooltip, { label: 'Second fixture action', side: 'bottom', delayMs: 500, portal: true },
        h(Button, { 'aria-label': 'Second fixture action', 'disabled': busy }, h(IconGlobeOutlineRegular, { size: 16 })))
    }

    function FixtureMark() {
      return h('span', {
        'data-fixture-workspace-mark': '',
        'style': {
          flex: '0 1000000 auto', minWidth: 0, marginRight: 6, overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis',
        },
      }, 'A fixture machine with a long name')
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('sidebar.workspaces.header.action', function* () {
          yield ctx.slots.register({
            name: 'sidebar.workspaces.header.action', id: 'fixture-add-workspace', order: 1,
          }, AddFixtureWorkspace)
          yield ctx.slots.register({
            name: 'sidebar.workspaces.header.action', id: 'fixture-second-action', order: 2,
          }, SecondFixtureAction)
        })
        ctx.slots.inject('conversation.hero.workspace.mark', () => ctx.slots.register({
          name: 'conversation.hero.workspace.mark', id: 'fixture-mark',
        }, FixtureMark))
      },
    }
  },
})
