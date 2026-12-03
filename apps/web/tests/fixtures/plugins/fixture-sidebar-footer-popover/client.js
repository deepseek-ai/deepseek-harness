/**
 * Sidebar footer action whose popover leaves the clipping sidebar column through
 * `position: fixed`, measured from its trigger as the Cordis panel and third-party
 * footer actions do, instead of portalling to the body.
 */
window.__ModuleLoader__.load({
  id: '@fixture/sidebar-footer-popover',
  factory(require) {
    const { createElement: h, useLayoutEffect, useRef, useState } = require('react')

    function FooterPopover({ useDocumentViewport }) {
      const viewport = useDocumentViewport()
      const [open, setOpen] = useState(false)
      const [anchor, setAnchor] = useState()
      const root = useRef(null)
      useLayoutEffect(() => {
        if (!open) return
        const rect = root.current.getBoundingClientRect()
        setAnchor({ left: rect.left, bottom: viewport.height - rect.top + 8 })
      }, [open, viewport])
      return h('div', { ref: root, style: { position: 'relative', width: '100%' } },
        open && anchor !== undefined && h('section', {
          'aria-label': 'Footer popover panel',
          'data-footer-popover': '',
          style: {
            position: 'fixed', zIndex: 30, ...anchor, boxSizing: 'border-box', width: 440,
            maxWidth: 'calc(100vw - 24px)', height: 240, padding: 12, background: 'Canvas', color: 'CanvasText',
          },
        }, 'Footer popover content'),
        h('button', { type: 'button', 'aria-expanded': open, onClick: () => { setOpen(value => !value) } }, 'Footer popover'))
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
          name: 'sidebar.footer.action', id: 'fixture-footer-popover',
        }, FooterPopover))
      },
    }
  },
})
