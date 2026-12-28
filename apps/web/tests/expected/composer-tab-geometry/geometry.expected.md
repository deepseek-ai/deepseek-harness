# Input card position across the Chat and Trajectory tabs

## Wide viewport (1680px, card at its cap)

- Chat: scrollbar-gutter stable, overflow auto/auto
- Chat scroller scrolls: true
- Chat reserved band: 5px
- Trajectory: scrollbar-gutter stable, overflow auto/auto
- Trajectory scroller scrolls: false
- Trajectory reserved band: 5px
- input card left edge moves between tabs: 0px
- input card right edge moves between tabs: 0px
- input card width changes between tabs: 0px

## Narrow viewport (800px, card shrinking with the column)

- Chat: scrollbar-gutter stable, overflow auto/auto
- Chat scroller scrolls: true
- Chat reserved band: 5px
- Trajectory: scrollbar-gutter stable, overflow auto/auto
- Trajectory scroller scrolls: false
- Trajectory reserved band: 5px
- input card left edge moves between tabs: 0px
- input card right edge moves between tabs: 0px
- input card width changes between tabs: 0px

## Wide viewport, gutter reservation removed in the page (control)

- Chat: scrollbar-gutter auto, overflow auto/auto
- Chat scroller scrolls: true
- Chat reserved band: 5px
- Trajectory: scrollbar-gutter auto, overflow auto/auto
- Trajectory scroller scrolls: false
- Trajectory reserved band: 0px
- input card left edge moves between tabs: 2.5px
- input card right edge moves between tabs: 2.5px
- input card width changes between tabs: 0px
