# F: Frontend

English | [中文](frontend.zh.md)

Rules for client packages and apps that render the Web and Desktop UI.

<a id="f1"></a>
## F.1: Use CSS and browser mechanisms for layout and animation instead of real-time JS calibration

### Reason

- **Define the need before choosing the means.** Most layout and motion does not need precise measurement: slight imprecision, or letting the browser run the animation and reflow, often satisfies the need. Even if JS could make a result more precise or easier to verify, that is not a reason to use JS; if CSS or a browser mechanism can do it, do not use JS.
- **When JS is required, control repaints, reflows and re-renders.** Limit frequent and unnecessary reads of getBoundingClientRect, offsetHeight and scrollHeight, repeated work in useLayoutEffect, and the re-renders they cause.
- **Observers or frame-by-frame animation mean the need should be redefined.** When ResizeObserver or MutationObserver handles layout, size or visibility, ask first why CSS cannot do it. Animation that reads or writes layout frame by frame with requestAnimationFrame usually stutters; animation that writes styles frame by frame to reproduce what a CSS animation, scroll timeline or view timeline can express, such as a marquee, should also use CSS. Keep only frame-by-frame animation with no CSS equivalent, such as canvas computation, pointer-following drag or an input-driven spring.
- **CSS has cost too.** Broadly matching :has(), selectors covering large ancestor ranges and CSS variables used down a deep inheritance chain let a local change trigger wide style recalculation and layout; keep selectors and variables local.

### Example, bad

```tsx ignore-check
useLayoutEffect(() => setCollapsed(list.scrollHeight > list.clientHeight), [items])
const width = useObservedWidth(containerRef)
const tick = () => { x += 2; el.style.transform = `translateX(${x}px)`; requestAnimationFrame(tick) }
```

All three move work into JS that layout or CSS animation could do: a reflow and extra re-render, a width subscription, and a frame-by-frame main-thread loop; the need itself is met by a constraint and an animation.

### Example

```css
/* Width range handled by the layout engine */
.panel { width: clamp(300px, calc((100% - var(--content-width)) / 2 - 48px), 360px); }
/* The parent gives the container its height; reveal driven by scroll position */
.container { container-type: size; block-size: 100%; }
.steps { max-height: 100cqh; }
.fade-in { animation: fade linear both; animation-timeline: view(); }
/* A marquee moves only transform, on the compositor */
.marquee { animation: marquee 12s linear infinite; }
```

The component keeps only data and classes: it no longer measures, holds no size state and runs no effect.

### Alternative

- Size, position and visibility: use clamp(), container query units with container-type, sticky and scroll-snap instead of JS computation. [F.2](#f2) covers selector scope and inheritance.
- Animation: for animation that reads or writes layout frame by frame, or writes styles frame by frame to express what CSS animation, a scroll timeline or a view timeline can express, use transition, @keyframes and scroll or view timelines instead of rAF; animate only transform and opacity so it can be composited.
- Visual timing: use CSS animation settings and compositable keyframes for delays, phase alignment, loops, and breathing effects. Do not use the Web Animations API to control this timing. For example, reading animation state with `getAnimations()` before setting `startTime` can force synchronous style recalculation. If compositor-driven CSS cannot meet the target, simplify or omit the effect only if the UI permits it. Otherwise, report the limitation and leave the change unimplemented.
- When measurement is unavoidable: concentrate it in an injected measurement hook, read once and commit in the same frame; use ResizeObserver or MutationObserver only for external change sources and explain why CSS cannot do it.

### Exception

- Virtualization, canvas, WebGL and native drawing.
- Cases that must hand sizes to the Host, write them to persisted data, or use them for decisions unrelated to styling.
- Imperative third-party controls that JS must drive, such as maps and editors.
- useLayoutEffect: see its [separate constraint](../defensive-patterns/client-components.md#uselayouteffect-is-not-a-default) in the client component rules.

### Note

Real-time JS calibration means reading layout results or writing styles frame by frame at runtime to decide layout, size, visibility, scroll or animation progress. It applies to client components that render the Web and Desktop UI and to their browser-side services; the Host has no layout, so it does not apply there.

### Enforcement

Review: flag real-time calibration in new changes: reading layout properties in useLayoutEffect and calling setState or writing styles from the result; frequent or unnecessary reads of getBoundingClientRect, offsetHeight or scrollHeight; ResizeObserver or MutationObserver for size or visibility; requestAnimationFrame reading or writing layout frame by frame, or writing styles frame by frame to express animation that CSS animation, a scroll timeline or a view timeline can express, except when CSS has no corresponding mechanism; selectors or CSS variables with too large a reach. Ask the author what must be exact, what can be relaxed, and why a browser mechanism cannot do it.

Reject proposals to control visual timing through the Web Animations API, even if it is the only implementation that meets the requested timing. For CSS effects covered by this rule, verify timing in the target browser and use a performance trace to confirm that the compositor advances the animation without per-frame main-thread work. When instances must stay in phase, measure the phase difference after staggered starts and restarts under load, and check it against the tolerance.

<a id="f2"></a>
## F.2: Limit style recalculation to what the interaction changes

### Reason

A sidebar toggle can make the browser recompute the style of every message even when only the title needs to move. An inherited value reaches descendants that never read it. A selector can also search a large subtree without restyling those elements. A debounce changes when the cost occurs, not its reach.

### Example, bad

```css
html:has([data-sidebar-collapsed]) { --menu-offset: 84px; }
.composer > * { --column-width: initial; }
.toolbar [data-slot='model'] { display: none; }
```

### Example

```tsx ignore-check
<button className={css.menu} data-compact={compact || undefined} />
```

```css
.menu[data-compact] { margin-inline-start: 84px; }
.column { max-width: var(--column-width); }
.editor, .toolbar { --column-width: initial; }
.modelLabel[hidden] { display: none; }
```

Put known state on the element that uses it. For a row that depends on its predecessor, derive a semantic relation while assembling the rows. If folding changes that relation, let the view select the appropriate variant and update only the affected row's marker. CSS maps the marker to spacing without rediscovering the order.

### Alternative

- Use a local class or a semantic attribute instead of a universal selector, even for direct children. Prefer a flex or grid `gap` for uniform spacing. Do not use `:has()` to infer state already available to the component.
- Set a variable on the smallest owner that needs it. Use `@property` with `inherits: false` for a value read only there. If children need it, stop it at named roots of unrelated subtrees. Check every consumer before resetting it, including alternate views and fullscreen panels.
- Do not style through `data-slot`, `data-slot-item` or other renderer markers. Pass state through the component interface or an existing binding and let the receiving plugin style its own element. `:global()` prevents CSS Modules from renaming a selector; it does not bypass native `@scope`. Inherited properties can still cross that scope.

### Enforcement

Apply the [keyed selector checks](../defensive-patterns/client-components.md#keyed-selectors). Review the expected scope before measuring. Use the [transcript restyle benchmark](../../benchmarks/transcript-restyle-browser/README.md) to check affected regions and evaluated rules separately in Web, macOS and Windows layouts. Verify the visual result with relevant plugins scoped. Do not delay feedback to hide excessive recalculation.
