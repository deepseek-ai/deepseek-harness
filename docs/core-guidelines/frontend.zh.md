# F：前端

[English](frontend.md) | 中文

适用于渲染 Web 和 Desktop UI 的客户端包与应用的规则。

<a id="f1"></a>
## F.1：布局和动画优先用 CSS 与浏览器机制，不用 JS 实时标定

### 原因

- **先定义需求，再选手段。** 多数布局与动效并不需要精确测量：轻微不精确，或让浏览器完成动画与重排，往往已满足诉求。即使 JS 能让结果更精确、更便于核验，也不构成使用 JS 的理由；CSS 或浏览器机制能做就不用 JS。
- **必须用 JS 时，控制重绘、重排与重渲染。** 限制高频而无必要的 getBoundingClientRect、offsetHeight、scrollHeight 读取和 useLayoutEffect 中的反复运算，以及由此触发的重渲染。
- **出现观察器或逐帧动画，说明需要重新界定需求。** 用 ResizeObserver、MutationObserver 处理布局、尺寸或可见性时，先问 CSS 为什么做不到。逐帧用 requestAnimationFrame 读取或写入布局的动画多数情况下会卡顿；逐帧写样式推进一段 CSS 动画、滚动或视图时间线能够表达的动画，例如跑马灯，也应改用 CSS。只有 CSS 没有对应机制的逐帧动画才保留，例如画布计算、跟随指针的拖拽、由输入求解的弹簧。
- **CSS 也有成本。** 广泛匹配的 :has()、覆盖大片祖先的选择器、沿深层继承链使用的 CSS 变量，会让局部变化触发大范围样式重算与布局；选择器和变量保持局部。

### 反例

```tsx ignore-check
useLayoutEffect(() => setCollapsed(list.scrollHeight > list.clientHeight), [items])
const width = useObservedWidth(containerRef)
const tick = () => { x += 2; el.style.transform = `translateX(${x}px)`; requestAnimationFrame(tick) }
```

三处都把 CSS 或排版引擎能完成的工作放进了 JS：分别引入重排与额外重渲染、宽度订阅，以及逐帧占用主线程；需求本身用约束和动画即可满足。

### 示例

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

组件只保留数据与 class，不再测量、不持有尺寸状态，也不需要 effect。

### 替代方案

- 尺寸、位置、可见性：用 clamp()、容器查询单位与 container-type、sticky、scroll-snap 代替 JS 计算。选择器范围和变量继承见 [F.2](#f2)。
- 动画：逐帧读写布局，或逐帧写样式推进 CSS 动画、滚动与视图时间线能表达的动画时，用 transition、@keyframes、滚动与视图时间线代替 rAF；只动 transform 与 opacity 以便合成。
- 动效时序：用 CSS 动画配置和可合成的关键帧表达延时、同相、循环和呼吸效果。不要用 Web Animations API 控制这类时序。例如，在设置 `startTime` 之前通过 `getAnimations()` 读取动画状态，可能强制同步重算样式。如果由合成器推进的 CSS 动画无法达到目标，只在界面允许时简化或省略该效果；否则说明限制，不实施这项变更。
- 确需测量：集中到注入的测量 hook，一次读取、同帧批量提交；ResizeObserver、MutationObserver 仅用于外部变化源，并说明 CSS 为何做不到。

### 例外

- 虚拟化、画布、WebGL 与原生绘制。
- 必须把尺寸交给 Host、写入持久化数据，或用于非样式决策。
- 必须由 JS 驱动的命令式第三方控件（地图、编辑器）。
- useLayoutEffect 的单独约束见[客户端组件规则](../defensive-patterns/client-components.zh.md#uselayouteffect-is-not-a-default)。

### 注解

JS 实时标定指在运行时读取布局结果或逐帧写样式，并据此决定布局、尺寸、可见性、滚动或动画进度。本条适用于渲染 Web 与 Desktop UI 的客户端组件及其浏览器侧服务；Host 端没有排版，不适用。

### 检查方式

审查：标记新改动中的实时标定写法：在 useLayoutEffect 中读取布局属性并 setState 或写样式；高频或不必要的 getBoundingClientRect、offsetHeight、scrollHeight 读取；用 ResizeObserver、MutationObserver 处理尺寸或可见性；用 requestAnimationFrame 逐帧读取或写入布局，或逐帧写样式推进 CSS 动画、滚动与视图时间线能表达的动画（CSS 没有对应机制时除外）；影响范围过大的选择器或 CSS 变量。要求作者说明哪些必须精确、哪些可以放宽、浏览器机制为何不行。

拒绝通过 Web Animations API 控制动效时序的方案，即使只有该方案能满足时序要求。对于符合本条的 CSS 动效，在目标浏览器中验证时序，并用性能记录确认动画由合成器推进，不增加逐帧主线程开销。如果多个实例必须同相，在有负载时错开启动和重启，测量相位差并核对是否在容差内。

<a id="f2"></a>
## F.2：把样式重算限制在交互需要改变的范围内

### 原因

开关侧栏时，可能只有标题需要移动，浏览器却重算了每条消息的样式。可继承变量会传给根本不读取它的后代。选择器也可能查找整棵子树，却不触发其中元素的样式重算。防抖只能改变开销发生的时间，不能缩小影响范围。

### 反例

```css
html:has([data-sidebar-collapsed]) { --menu-offset: 84px; }
.composer > * { --column-width: initial; }
.toolbar [data-slot='model'] { display: none; }
```

### 示例

```tsx ignore-check
<button className={css.menu} data-compact={compact || undefined} />
```

```css
.menu[data-compact] { margin-inline-start: 84px; }
.column { max-width: var(--column-width); }
.editor, .toolbar { --column-width: initial; }
.modelLabel[hidden] { display: none; }
```

把已知状态直接标在使用它的元素上。某行的样式依赖前序行时，在组装阶段计算语义关系。折叠会改变关系时，展示层选择对应的关系，只更新受影响行的标记。CSS 按标记决定间距，不必重新推断顺序。

### 替代方案

- 用组件自己的 class 或业务属性精确定位，即使只选直接子元素也不要用通配符。等间距优先用 flex 或 grid 的 `gap`。不要用 `:has()` 反查组件已经知道的状态。
- 把变量声明在需要它的最小范围。只有本元素读取时，可用 `@property` 声明 `inherits: false`。部分后代需要时，在无关子树有明确标识的根节点重置变量。重置前核对所有使用方，包括其他视图和全屏面板。
- 不要用 `data-slot`、`data-slot-item` 等渲染器标记定位样式。通过组件接口或已有绑定传递状态，让接收方插件为自己的元素设置样式。`:global()` 只阻止 CSS Modules 改名，不能穿透原生 `@scope`；可继承属性仍能跨作用域传递。

### 检查方式

执行[带键选择器检查](../defensive-patterns/client-components.zh.md#keyed-selectors)。评审时先确定必要范围，再用[对话样式重算基准](../../benchmarks/transcript-restyle-browser/README.zh.md)在 Web、macOS 和 Windows 布局下分别核对重算区域与求值过的规则。为相关插件开启样式隔离后核对视觉结果。不要靠延迟反馈掩盖过度重算。
