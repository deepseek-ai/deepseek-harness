---
description: "开发者工具底部面板中的实验性插槽页签：面向实时 Slot 与 Factory 树的 Elements 风格检查器。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-slot-inspector

[English](README.md) | 中文

## 概述

在 NodeJS 诊断的开发者工具底部面板中贡献 **插槽** 页签，为 `ctx.slots.snapshot()` 提供的 Slot 与 Factory 声明拓扑提供 Elements 风格的工作流：树悬停与选择联动页面中的渲染锚点，页面选取器选择声明，属性面板解释选中声明、其占用情况以及逐实例的 React 派生身份与 props，边界浮层映射全部已渲染声明。不使用 Chrome inspector 前端。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

[开发者工具组合包](../inspector-profile/README.zh.md)以 `slot-inspector` 挂载本插件，并挂载拥有底部面板的 [Inspector](../inspector/README.zh.md) 宿主。按 **Ctrl/Cmd+Shift+.** 打开面板；**NodeJS 诊断** 与 **插槽** 是同级页签，点击 **插槽** 切换正文。宿主拥有页签条、面板高度、收起开关、快捷键、iframe 可见性与错误边界。本插件不提供独立底部面板；没有 Inspector 宿主的页签 slot 声明时，它不会注册任何可见内容。

交互模型参照 DevTools Elements 面板，但把 DOM 节点换成 Slot 声明：

- **树导航。** 树展示当前声明快照；普通 Slot 变化与子 Slot 变化会刷新树，不声明子 Slot 的 Factory 定义变化要等下一次刷新或重新挂载。Factory 定义作为根节点，其声明的子 Slot 显示在下方。行上显示声明 kind、key、已注册项数量、实例数量与 scope。Slot 注册数统计账本中的全部 entry，实例数统计 Inspector UI 之外已挂载的 DOM anchor；Factory 行只显示实例数。Factory 根节点按名称字典序排序，每个节点的 children 也按名称字典序排序；根 Slot 顺序保持快照顺序。数量在面板渲染时采样。上下方向键移动选择，左右方向键收起、展开或选择父节点/第一个子节点，Home/End 跳到首尾行，Enter 选择当前行。从页面选取后，树会展开祖先并保持选中行可见。
- **页面联动悬停与选择。** 悬停树行会预览页面中所有已渲染的 `[data-slot]` 或 `[data-slot-factory]` 实例；点击或按 Enter 选中该行，闪烁全部实例，并在每个实例上留下持久选中边框与名称标签。在属性面板中选择实例会把持久边框、闪烁和标签收窄到该实例。属性面板与页面选择描述同一个声明。
- **从页面选取。** 检查模式按钮把页面指针变为十字准星。悬停会暂时隐藏持久声明高亮，只通过同一套 CSS 边框与标签标记高亮指针下的实例；点击后在树中选中其声明、展开祖先、闪烁实例并退出该模式。Esc 或窗口失焦取消。选取期间 Inspector UI 保持可操作，页面自身激活被屏蔽。
- **属性。** 右侧面板展示声明 kind、scope、声明 entry、子 Slot 数量和注册者。对 Slot 还会把每个占用项压缩为一行：id/key、可知的注册包、注册者、顺序、优先级，以及该 entry 是生效还是被遮蔽。DOM 区展示已渲染实例数量和每个实例的选择器、所属包；点击实例行会切换其详情折叠并选中该实例，尾部的定位图标会滚动到它、闪烁并选中它。多个实例详情可以同时保持展开，展开实例时渲染 Props 树默认展开。没有已渲染实例的声明会在树状态行和属性面板中说明。
- **实例详情。** 展开的折叠面板读取锚点的 React Fiber，给出渲染来源、渲染 props，以及 Slot 中每个已渲染 entry 的 id/key、顺序、优先级、插件 module 与注册者。Factory 实例展示 definition 的 module、注册者与输入 props。渲染 Props 折叠面板在实例展开时默认打开，显示一个嵌套的有界树，汇总函数、循环引用、getter 与非 JSON 值；没有可用 Fiber 数据的实例会提示详情不可用。描边锚点上的标签使用同一份包名与名称数据。
- **边界图。** 边界按钮切换 Inspector UI 之外全部已渲染 Slot 与 Factory 的边框与标签。[`slot-dom.ts`](src/client/slot-dom.ts) 找出每个实例实际渲染的后代盒子，在盒子上写入 marker 属性与唯一 CSS anchor name，再由 CSS anchor 定位让 `::before` 边框与 `::after` 标签在布局、滚动和尺寸变化时保持附着，不创建浮层元素。开启期间，标记集合每秒刷新一次，并在页面点击后的浏览器空闲时再刷新；关闭边界或卸载面板会停止计时器。全部、悬停和选择标记以不同粗细共存。
- **布局。** 拖动树与属性面板之间的竖向分隔线，或使用方向键、Home、End 调整分割位置。NodeJS 诊断面板拥有高度与收起控件。

本插件不读取配置，也不改变 Session 数据；需要 Web 客户端和 Inspector 宿主的页签 slot 声明。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部细节 — 点击展开</summary>

插件注册一个 root 作用域的 `devtools.bottom.tab` list entry，id 为 `slots`，label 为按当前语言解析的 thunk。[Inspector 宿主](../inspector/README.zh.md)通过其唯一的 `shell.bottom` entry 声明该 slot，并只挂载当前 active entry 的组件。本包不注册 `shell.bottom` entry、页签条、portal 或面板外壳。

[`sources.ts`](src/client/sources.ts) 把普通 `slots/changed` 事件转换为引用稳定的树 observable；Factory definition 会进入同一份快照；子 Slot 变化会刷新它，不声明子 Slot 的 Factory 自身变化不会。[`slot-dom.ts`](src/client/slot-dom.ts) 在显示场景变化时查询渲染锚点，遍历其直接子元素，只穿过 inline `display` 为 `contents` 的元素，并把 SVG 盒子映射到最近的可渲染 HTML 宿主，再在盒子上写入 marker 属性、唯一 anchor-name 自定义属性与标签属性；隐藏元素不做单独过滤。它把全部边界、悬停和选择拆成不同层并做差量更新，因此指针移动只更新光标下的实例；全部边界层在可见期间每秒刷新，并把点击后的刷新合并到 `requestIdleCallback`。[`SlotInspector.tsx`](src/client/SlotInspector.tsx) 每次渲染采样一次渲染锚点，供树行数量与当前实例列表共用。定位动作还会比较滚动容器的 `scrollHeight` 与 `clientHeight`，在把实例滚入视图前发送阅读意图。CSS anchor 定位绘制 `::before` 边框与 `::after` 标签；指针选取使用事件目标，只有最终点击通过 `elementFromPoint` 解析。模块不使用 MutationObserver、几何循环、浮层 DOM 或选取预览层；只有闪烁计时器负责移除闪烁标记。[`react-occurrence.ts`](src/client/react-occurrence.ts) 按需从 React 的 DOM Fiber 指针和渲染器组件 props 读取实例详情，[`inspect-value.ts`](src/client/inspect-value.ts) 在嵌套树渲染前限制实时 props 对象的嵌套深度与条目数。检查工作会忽略插槽检查界面（`data-slot-inspector-panel`）和旧 Inspector 面板（`data-inspector-panel`）两个区域。

</details>

-----

<a id="model-experience"></a>
## 模型体验

无，因为该浏览器检查页签不注册工具、提示内容或 Session 事件。

#### KV Cache 影响

无；本插件不修改模型请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **面板由宿主拥有** — 只有在 NodeJS 诊断宿主声明 `devtools.bottom.tab` 时，插槽页签才会渲染；本包不提供后备面板。其他页签激活时宿主会卸载页签正文；收起面板只会隐藏面板，页签正文、已开启的边界标记及其刷新计时器继续运行。
- **声明级选择而非 DOM 节点选择** — 一个树节点可能对应多个渲染 DOM 实例；树悬停与树选择作用于整个集合，而在属性面板选择实例会把持久边框和闪烁收窄到该实例。页面选取悬停只标记指针下的实例。
- **声明拓扑而非 DOM 顺序** — 树跟随 Slot 注册声明拓扑，而不是文档顺序。
- **运行时详情需要 React Fiber 数据** — 没有可访问 Fiber 记录或渲染器组件结构的锚点（如手写静态 DOM）会提示详情不可用，但仍支持边框与标签。
- **依赖 React 内部结构** — 实例详情读取私有 React DOM Fiber 指针与渲染器组件 prop 布局；React 或渲染器内部结构变化可能暂时关闭详情，降级为不可用提示。
- **Factory 拓扑刷新** — 声明子 Slot 的 Factory 会经由这些 Slot 变化刷新树；不声明子 Slot 的 Factory definition 在面板保持打开时新增或销毁不会更新树，需等待另一项普通 Slot 变化刷新快照或面板重新挂载。
- **暂缓的实例字段** — 实例 inject 信息与解析后的 registration label 暂不展示，因为 React 合并后的组件 props 不再保留这些合并前的值。
- **Portal 内容** — 边框与标签来自 Slot 锚点的可见后代，因此通过 portal 移到其他 DOM 树的内容不贡献任何内容。
- **占用项注册包推断** — 只有当该身份恰好对应一个 active 占用项，且已渲染实例通过 React Fiber 暴露一致的 module 时，占用项行才显示所属包；被遮蔽、未渲染、重复或冲突的 entry 不显示。
- **标记发现是结构性的** — 渲染盒子是每个实例的直接子元素，并且只穿过 inline `display` 为 `contents` 的元素；隐藏元素不做单独过滤，发现盒子时不读取 computed style。CSS 定位跟随布局，不做尺寸测量。SVG 盒子使用最近的可渲染 HTML 宿主。纯文本锚点没有可画边框的盒子，通过 portal 移动的内容不贡献任何内容。
- **边框是视觉辅助而非几何依据** — 边框与标签只是对按结构发现的渲染盒子的概览展示；transform、裁剪、页面伪元素与 portal 都可能让它们与最终像素不同。边框和标签复用每个被标记盒子的 `::before` 与 `::after`，因此页面自身生成这些伪元素时，标记期间可能受到视觉影响。不要把边框当作精确布局测量，也不要以它作为声明与实例数据逻辑正确性的判定标准。
- **DOM 视图是采样的** — 实例列表与树行数量在面板渲染或场景选择变化时采样；之后挂载、移动或变化的 Slot DOM 要到下一次渲染或交互才体现。全部边界标记在开启期间每秒刷新，并在页面点击后刷新；悬停与选择标记在目标或实例变化时刷新。已标记的盒子会继续跟随 CSS 布局、滚动与尺寸变化。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

无。

</details>
