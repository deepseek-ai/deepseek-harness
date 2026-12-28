# DSH unified corner-radius standard

English | [中文](ui-radius.zh.md)

## Summary

Choose consistent corner radii by component role and size, and align nested regions, hover fills, backgrounds, and strokes. This standard covers buttons, cells, cards, menus, dialogs, and avatars in DSH Web and Desktop.

## Table of Contents

- [Scope and authority](#scope)
- [Select the radius](#radius-scale)
- [Reuse tokens and preserve deliberate shapes](#shapes)
- [Nested geometry and hover](#nested-hover)
- [Settings card materials](#settings-cards)
- [Apply and verify](#verification)

<a id="scope"></a>
## Scope and authority

This reference defines the DSH Web and Desktop radius scale, curve rules and component exceptions. Use the [UI design skill's geometry decisions](../.agents/skills/dsh-client-ui-ux/SKILL.md#component-geometry) to select and review their application. A local visual adjustment stays scoped to the named component or family and does not automatically change the global scale.

The [Web UI style reference](web-styling.md) defines general styling ownership. Shared values live in [`base.css`](../packages/client/ui-theme/src/styles/base.css), and curve behavior lives in [`corner-shape.css`](../packages/client/ui-theme/src/styles/corner-shape.css). Update the theme implementation and both language versions of this standard together when changing a rule.

<a id="radius-scale"></a>
## Select the radius

H means designed outer height in CSS pixels, including borders. R means the ordinary circular radius written in CSS `border-radius`, before the browser clamps overlapping corners: engines without `corner-shape` render it unchanged, and engines with it scale R by `1 / 0.72` so the superellipse keeps the same apparent corner size as that ordinary radius. Choose the component role first, then its size variant; width, label length, incidental wrapping, and content expansion do not independently select a larger radius.

| Role | Typical dimensions or examples | Radius | Shared token |
|---|---|---|---|
| Small detail | Below H20; keycaps, inline code, tiny controls | R3 | `--dsw-radius-xs` |
| Compact control | H20–28; small buttons, compact icon buttons, compact menu items | R6 | `--dsw-radius-sm` |
| Standard control or single-line cell | H32–40; buttons, inputs, selects, navigation rows | R9 | `--dsw-radius-md` |
| Large control or grouped content | Large buttons, deliberately multiline cells, nested form groups | R12 | `--dsw-radius-lg` |
| Independent content card | Settings cards, guide entry cards | R14 | `--dsw-radius-xl` |
| User message bubble | Text bubbles in the transcript | R19 | `--dsw-radius-panel` minus 1px |
| Main enclosing surface | Composer, dialogs, main or floating panels | R20 | `--dsw-radius-panel` |

Prefer an existing shared size variant when a proposed control falls between these bands. A taller card remains a card: do not promote it to R20 merely because it exceeds a button's height. A multiline cell intentionally designed for multiple lines uses R12; an ordinary button whose label wraps retains its button variant.

Concrete defaults: `Button` uses H28/R6 for `sm` and H36/R9 for `md`, including outline variants. Standard H32 inputs and H36 selectors use R9. The Workspace files and New terminal guide entries both use R14, including title-only and described variants. Reserve R20 for their enclosing panel or dialog, not those entries. Composer statistics and the context-occupancy trigger use compact-control R6 with the theme curve, including hover, expanded, and focus states.

Code blocks, diffs, and preview cards share R12: changed-file entry cards, delivered-file cards, submitted-plan cards, created-task cards, generic file attachment cards before and after sending, and hover preview panels. The 40px icon tiles inside changed-file, delivery, submitted-plan, and created-task cards use R6 (`--dsw-radius-sm`) on all four corners and share the same neutral tile fill and border in both themes. Their hover fills keep the same contour.

<a id="shapes"></a>
## Reuse tokens and preserve deliberate shapes

Reuse `ui-primitives` controls before adding feature-owned geometry. Use `box-sizing: border-box` for fixed outer dimensions. Filled, outline, ghost, loading, and disabled variants keep the same size and radius; hover, pressed, selected, and focus states do not change the radius.

Consume the named tokens instead of introducing local values such as 10px, 14px, 18px, or 24px for controls, cards, dialogs, and menus; snap a value that falls between tiers to the tier of its role. Use a local value only where no tier fits the geometry; the [radius exception record](../packages/client/ui-theme/tests/expected/radius-exceptions.expected.json) pins each permitted file, selector, and declaration rather than exempting whole packages, and it is currently empty. A family-specific property may refer to a shared token, as `--dsl-guide-entry-radius` does. Geometry derived from a real inset may use `calc()`; it is not an additional scale tier.

Ordinary rounded surfaces use the theme's `superellipse(1.5)` curve where supported. `corner-shape` is not inherited: the theme applies it to elements and their `::before`/`::after`. Unsupported engines retain ordinary circular corners at the written radius. Radius tokens keep their written ordinary values and multiply by `--dsw-corner-radius-scale`, which is `1` outside the support guard and `1.3889` (`1 / 0.72`) inside it; a local literal radius uses the same multiplier, for example `calc(10px * var(--dsw-corner-radius-scale, 1))`. Rules that opt out with `corner-shape: round` keep literal radii unscaled, and drawing details of 3px or less keep raw pixels because the two curves are indistinguishable at that size. A rule that inherits its parent's radius (`border-radius: inherit`) also declares `corner-shape: inherit`; otherwise the child draws the parent's circular ends as a superellipse. Do not introduce component-specific smoothing that makes a fill and its outline curve differently.

Preserve intentional circles and capsules: avatars and status dots use `50%`; explicit pills and full-round tracks may use `999px`. Pair every such full-round declaration with `corner-shape: round` in the same rule. A superellipse cannot draw a semicircular end, so a finite radius whose scaled value reaches half the element's height is also a capsule: write it as `999px` with `corner-shape: round`, not as a scaled radius; the radius stylesheet spec rejects such a rule when it declares its height. Do not turn every button into a capsule just because its height is small. Tiny drawing details of 3px or less, such as glyph marks, swatches, or chart bars, may retain their established local geometry; they do not justify arbitrary radii on surrounding controls.

Both the avatar container and its `img` must remain circular; an image that inherits only `border-radius` still needs an explicit `corner-shape: round` or must inherit the curve from its circular container. Keep equal width and height on both. See [Account settings](../packages/client/ui-settings-account/README.md#use-this-package) for account avatar sizes.

Edge-to-edge docked surfaces and adjoining cells may use R0 on shared edges. A header, footer, or image flush with a card rounds only its exposed outer corners; preserve square internal joins rather than rounding every child on all four sides.

<a id="nested-hover"></a>
## Nested geometry and hover

Distinguish these three arrangements before changing a child radius:

| Arrangement | Rule | Example |
|---|---|---|
| Circular concentric inset | Inner R = max(0, outer R − inset); both arcs share a center and use `round` | Outer R16, inset 4, inner R12 |
| Fill flush against an enclosing edge | The enclosure owns the visible corner; clip the fill or inherit the matching corner | A split-button card with two independent hover regions |
| Separate card or form group inside another surface | Choose the child's semantic tier; do not subtract all parent padding mechanically | R12 editor within an R14 settings card |

Standard menus use outer R12, 4px padding, and R9 items, including command selection, task menus, and the exposed highlights in the subagent switcher menu. Tree disclosure gutters retain their indentation. Compact menus use outer R9, 4px padding, and R6 items. Shared `SegmentedControl` uses outer R9, 4px inset, and R6 segments/indicator; `SegmentedTabs` uses outer R12, 4px inset, and R9 segments/indicator. Keep indicator offsets, width calculations, submenu alignment, and pointer bridges consistent when changing padding.

The radius subtraction is also the nominal sizing rule for nested superellipses: on engines with superellipse a radius token already carries the corner scale, so `calc(var(--dsw-radius-lg) - 4px)` is the rendered outer radius minus the physical inset, and a derived outer radius adds the inset multiplied by the same scale. Equal exponents do not make them exact offset curves, so their diagonal gap may differ from the side inset. Keep the shared superellipse menu and segmented-control treatments; use circular arcs when strict equal radial spacing is required.

A single clickable surface paints hover on itself. A flush pseudo-element or overlay uses the same radius and curve as the visible enclosure. Avoid a separately rounded fill that leaves a crescent between the background and the border.

For a split guide card, put the shared radius and clipping on the outer card; give the flush inner buttons square corners. Each button may keep its own hover color, while the outer card clips both fills to one contour. Keep dropdown menus outside the clipped subtree through the existing portal. Preserve a visible keyboard focus treatment rather than clipping an external focus ring away.

```css
.entry {
  border-radius: var(--dsl-guide-entry-radius);
  overflow: hidden;
}

.main,
.trigger {
  border-radius: 0;
}
```

The enclosing guide sets `--dsl-guide-entry-radius: var(--dsw-radius-xl)`. Do not give the inner buttons their own R20 ends while the outer card is R14.

<a id="settings-cards"></a>
## Settings card materials

Account profile, balance, model-provider, preset, and plugin cards share this default material. Selected, warning, error, and expanded states may use their existing semantic colors while retaining the geometry.

```css
.card {
  border-radius: var(--dsw-radius-xl);
  border: 0.5px solid var(--dsw-alias-settings-card-stroke);
  background: var(--dsw-alias-settings-card-fill);
}
```

The theme resolves the card fill to `--dsw-alias-bg-layer-2` and the stroke to `--dsw-alias-border-l4` on `body`, where palette aliases exist. Feature styles consume these aliases in both palettes. Nested editors use R12 and the existing module fill. Account usage/top-up links follow H36/R9 Button geometry; authorization buttons use the shared Button.

Flat neutral borders use the shared 0.5px hairline. Elevated menus, popovers, dialogs, and panels use `border: 0` with the existing `--dsw-elevation-*` material, whose shadow includes the hairline. Do not add a second neutral border over that stroke or add a shadow to an ordinary settings card merely to distinguish its tab. Preserve semantic state-colored borders and the existing translucent-menu backdrop behavior.

A page-level radius review compares roles and silhouettes together, including native small selection controls. Token compliance only establishes membership in the scale; it does not establish that adjacent roles or nested contours look coherent. Use the [geometry cases](ui-design-review-cases.md#geometry) for the comparison method, while this document remains the owner of values and curve rules.

<a id="verification"></a>
## Apply and verify

1. Inspect the requested components together with their shared primitives, overlays, pseudo-elements, and sibling variants. Classify roles before replacing values; do not map every occurrence of one old radius to the same new token.
2. Change the shared owner where appropriate, then align dependent fills, child corners, clipping, and state styles. Keep independent child cards on their own tier.
3. Compare actual rendered outer size, radius, curve, fill, and stroke in light and dark themes. Inspect normal, hover, pressed/selected, disabled, and keyboard-focus states where applicable; for split buttons, hover both halves. Check a narrow layout and longer labels when they can affect the component.
4. Use the existing radius, corner-shape, and elevation stylesheet guards and the smallest relevant browser scenario. The radius guard rejects off-scale literals and unknown tokens; it cannot determine whether a valid token is appropriate for a component or whether two rendered contours align. Confirm those visually.
5. Follow repository validation and documentation requirements for the actual diff. Update affected expectations only after confirming the intended appearance. Report the resulting rule, tested surfaces, and any unverified states; do not add tests that merely repeat CSS values for a trivial local adjustment.
