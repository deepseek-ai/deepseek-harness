---
description: "dsh Web 客户端共享的 React UI 原子组件：控件、图标、Markdown 与数学公式渲染，以及终端/读取/差异/搜索/网页输出卡片（零 Cordis）。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-primitives

[English](README.md) | 中文

## 概述

使用 `dsh-client-ui-primitives`，通过共享 React UI 构建 Web 客户端控件并渲染 agent 输出。它提供标准控件、图标、锚定浮层，以及用于带 TeX 公式的 Markdown、终端输出、文件读取、差异、搜索、网页检索和 JSON 的渲染器。这些渲染器会丢弃原始 HTML、限制链接并解析 ANSI 转义序列，以处理不受信任的模型输出。组件不 import Cordis 运行时；调用方提供本地化 label，主题相关颜色使用 `--dsw-*` 设计 token。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

复选框保留原生输入语义，使用统一圆角，勾选图形定位于输入包装框；强制颜色模式使用原生控件。空输入框的图标与占位文字使用相同的辅助颜色。触摸输入条件下，文本输入字号不低于 16px。分段标签沿用统一的键盘焦点描边，并保留选中指示。选中和禁用的标签在悬停时保留状态底色。

`Toast` 在浅色和深色模式下均使用主题的系统提示背景与文字颜色。`Menu` 数据条目与 `MenuItemButton` 组件条目接收功能 owner 提供的有效快捷键，并在末端以无背景的浅灰色文字对齐显示，子菜单也采用同一呈现。菜单行的分割线与该行内容区的左右边缘对齐。主指针为粗指针（`pointer: coarse`）且未使用[键盘导航](#input-modality)时，菜单隐藏这些提示。键盘导航会显示提示，直到下一次指针按下；快捷键绑定始终生效。`ShortcutKeys` 默认以无方块的按键文字显示菜单和行内提示。`tooltip` 变体在深色气泡上使用稍浅的键帽，以加号连接的组合则共用一个填充色块。`Tooltip.shortcutKeys` 将键帽与可选的本地化操作文本垂直居中排列，标签为空时只显示按键。可选的 `className` 供调用方设置交互状态样式。`Modal` 使用框架共享的浮层起点，视口边距至少为 24px。其遮罩不绘制 Windows 顶栏区域，覆盖整个视口的模态层仍阻挡背景点击。`Modal` 与设置外壳通过 `useModalLayer` 共用顶层 Esc 和 Tab 处理，关闭时恢复先前焦点。关闭后保留在 DOM 中的弹窗仅恢复仍停留于内部的焦点，不覆盖已经移到其他位置的焦点。`closeTopModal(document)` 请求前台弹窗当前的关闭操作；上层菜单或未注册的对话框会阻止关闭其后方弹窗。组件通过 `isBehindModal` 避免将焦点移到嵌套弹窗后方。菜单先消费自己的 Esc，再由模态层处理关闭。 `observeComposition` 为局部弹层和录键处理提供相同的 composition-end 与旧版 IME 保护；调用方随交互生命周期释放其 document 监听。

`isMobileDevice()` 识别 iOS 和 Android 手机及平板，供自动聚焦和收起键盘使用。它识别 UA 中的 `Android`、`iPhone`、`iPad` 或 `iPod`，以及报告 `MacIntel` 且触摸点数大于一的 iPad。其他设备（包括 Windows 触屏电脑）返回 false，不受窗口宽度影响。函数缓存首次判断结果，供页面内的所有调用方共享；组件重新挂载会复用该结果，重新加载页面时会再次读取浏览器环境。识别出的移动设备需要用户主动聚焦文本输入框。隐藏移动平台信息的浏览器模式或自定义 UA 可能导致识别失败；未识别的 UA 返回 false。仅凭桌面 UA 无法区分 Android 平板与 Linux 电脑。Slot 组件通过标准 prop [`useMobile`](../ui-responsive/README.zh.md) 读取同一结果。

弹窗自动进入及弹窗、菜单回焦，包括通过 Esc 和应用关闭快捷键触发的回焦，均使用 `focusWithoutRing(element, options?)`，在 Tab 或方向键导航恢复正常焦点样式前抑制外轮廓线。弹窗容器仍不绘制焦点外框。原有边框、阴影和错误状态保持不变。用 `data-modal-autofocus` 标记弹窗的初始控件，让模态层先保存触发控件，再移动焦点。随弹窗挂载的控件不得使用 React `autoFocus`，因为它会在保存触发控件前执行。弹窗容器获得焦点时，Tab 和 Shift+Tab 分别进入第一个和最后一个可聚焦控件。

本包是带 `immediately: true` 的动态插件包，其代码只在浏览器中运行。它的 `/client` 入口 `lib/client.js`（由 `src/client/index.ts` 构建）目前仍导出供其他 bundle require 的实体值，这是会逐步缩减的历史例外（[导出规则](../AGENTS.md#export-discipline-client-plugin-packages)）；浏览器中的 bundle 按包名或 `/client` 子路径取得这些导出，两者指向模块表中的同一行。为兼容仓库外的代码，包根的类型复用 `./client` 的声明，包根运行时 `lib/index.js`（由 `src/index.js` 构建）是只有空 `apply` 的 Host 入口（[包根](../AGENTS.md#hand-written-package-roots)）。因此在 Node 中包根不提供实体值：代码从 `/client` 子路径 import，在浏览器外运行这些值的测试把该子路径解析到源码（[Client 测试运行时](../../test-support/client-runtime/README.zh.md#module-resolution)）；仓库代码只通过 `/client` 引用本包。独立消费方自行提供开发依赖（[依赖规则](../AGENTS.md#dependency-declaration)）。Client 构建把 KaTeX、Shiki 和 Markdown 解析器打包进 `lib/client.js` 及其 chunk。TypeScript、shell 和 JSON 语法随入口登记；其余 Shiki 语言在首次使用时连同它需要的 chunk 一起下载。KaTeX 的字体作为包资源位于 `lib/assets/vendor/katex/dist/fonts/`，每种字形一个文件。

只要 Web 客户端需要标准控件或 agent 输出渲染器，就用这些原子组件拼装功能 UI。它们只经 React 渲染，并从主题取得 `--dsw-*` 设计 token，因此无需导入主题或 slot 系统即可适配任意插件。

<a id="component-catalog"></a>
### 组件目录

在功能包里写控件之前，先查这张表。插件无法导入另一个插件的组件，因此本包是控件唯一可以共享的地方：合适的就复用，有意的视觉差异提升成 prop，而不是另起一份拷贝。

| 导出 | 是什么 |
|---|---|
| `Button` | 可点击操作；`variant` 选择 `primary`、`ghost`、`outline` 或 `toolbar`。描边操作使用内侧细线。ref 指向原生按钮，供焦点控制与浮层锚定使用。 |
| `Switch` | 36×20 的双态开关。关闭态滑块读取 `--dsw-alias-switch-thumb`，在两种主题下均保持亮色；开启态滑块与品牌色轨道形成对比。禁用控件使用半透明样式。`label` 必填，控件不可能在没有名称的情况下发布。可选的 `autoFocus` 与 `describedBy` 直接传给原生按钮。 |
| `SegmentedControl` | 两段或更多等宽分段加一个滑动指示块的 tablist，用于在几种模式间切换一张卡片或面板；选中项由调用方持有，`label` 为列表命名。`id` 派生每个 tab 的 id（`<id>-<value>`）及其控制的面板 id（`<id>-<value>-panel`），面板由调用方渲染并用 `aria-labelledby` 指回 tab；分段可 `disabled` 并带 `title`，控件级 `disabled` 在当前面板有进行中的操作时锁住全部分段。 |
| `Checkbox` | 带标签的原生复选框，支持受控状态、键盘交互和禁用样式；调用方提供本地化的 `label` 文本。`modalAutofocus` 将输入标记为所属 Modal 的初始焦点，本身不会移动焦点；`indeterminate` 显示部分勾选的分组开关的混合状态。 |
| `Input` | 单行文本输入，用于搜索框与行内表单。ref 指向原生输入框，供焦点控制使用，并在卸载时清空。 |
| `InlineEditor` | 自动聚焦的多行行内编辑器，用于排队消息、goal 等短草稿。它随文本和宽度增高，最多六行，之后滚动；Enter 保存，Shift+Enter 换行，输入法组合中的 Enter 不生效，Escape 取消。调用方提供本地化 `label`，并在 elevated 表面上重绑滚动条。 |
| `ZoomControls`, `DOCUMENT_ZOOM` | 悬浮文档缩放控件，接收本地化标签、固定预设，以及可见性和交互状态回调。省略 `fit` 时不显示适配项。工具栏带 `data-document-zoom-controls`，可见时另带 `data-document-zoom-visible`。owner 的 `className` 覆盖 `bottom` 与 `max-width`，不受样式表加载顺序影响；`inset-inline-start` 和 `transform` 负责居中与进出场位移，`opacity` 负责淡入淡出，三者都由原语保留。渲染器共用导出的缩放范围。 |
| `Menu`, `MenuItemButton` | 由 `items` 数据行、分隔线与分组标题构成的下拉菜单，支持嵌套子菜单；`children` 在同一列表中加入组件行，每行一个 `MenuItemButton`（`separatorBefore` 开启新分组）。`MenuItemButton.current` 通过 `aria-current` 标识当前页面或视图，不改变选中状态或外观。所有行共享样式、键盘走位与焦点归还；两类行的关闭都是 owner 状态的改变。打开期间 `↑`／`↓`（以及 Home、End）在列表中走位，Tab 选定聚焦行，Shift+Tab 关闭并把焦点还给锚点；Escape 先退出已打开的子菜单，再关闭根菜单。选定一行同样把键盘还给锚点——除非拥有者自己移动了焦点。只拦截位于锚点或列表内的键盘。未设置 `search` 时，`autoFocus` 会在打开时聚焦首个可聚焦的菜单项。 带 `disabledReason` 的禁用 `MenuItemButton` 仍可悬停和聚焦（`aria-disabled`），但不能激活；它在 `Tooltip` 中显示原因，并把原因作为该行的描述。 |
| `MenuGroup`、`observeStickyMenuGroups` | 为自定义菜单与列表框提供本地化、可访问的分组，共用吸顶标题样式与原生交叉／尺寸观察；调用方负责观察器的生命周期。 |
| `Pill` | 可选中的胶囊按钮，用于视图切换与筛选器；接受 `active` 与 `onClick`。 |
| `SegmentedTabs` | 受控的等宽分段标签，支持滑动指示条及左／右方向键、Home、End 导航。调用方提供文案、标签与面板 id，以及面板内容。默认 `size="md"` 总高 42px、内边距 4px；`size="sm"` 总高 34px、内边距 2px。 |
| `Tag` | 只读胶囊徽章；`tone` 选择八种配色之一。 |
| `PathLabel` | 单行文件路径：目录使用弱化颜色，文件名使用主色，悬停可查看完整路径。空间足够时靠左显示；溢出时保留尾部并在左侧渐隐，路径或尺寸变化时更新。 |
| `MarqueeText`、`useHoverMarquee` | 静止时以省略号截断的单行文字，以及让它滚动显示的 hook：把 hook 返回的指针处理函数展开到所在的行上，指针停在行上时，被截断的文字以 30px/s 匀速移到末尾并停在那里，仍有文字被遮住的边缘渐隐；离开时立即回到开头。移动由样式表的动画完成，hook 每次进入只测量一次溢出宽度。`hold` 让文字在指针不在行上时也保持滚动显示，例如行的菜单打开期间。溢出不超过 8px、触摸指针以及放得下的文字都不滚动；减少动态效果时直接显示末尾。 |
| `StateDot` | 10px 槽内的绿色 `done`、琥珀色 `warning`、红色 `error`、中性灰色 `idle` 圆点，以及 tertiary 灰色 14px 旋转 `ongoing` loading；它的自转与呼吸亮弧都是各自合成层上的 CSS transform 动画，因此不需要逐帧重绘文档就能持续转动。每个可见 loader 的相位都来自一个锚定到显示帧的负 `animation-delay`，因此在不同时刻出现的 loader 仍然同相旋转。运行稳定后它不会在每一帧执行任何工作。浏览器重新启动动画或推迟启动时，loader 会短暂暂停这三条动画，在下一个实际渲染帧重新锚定相位，因此相位偏差保持在一帧以内，不会累积。强制颜色模式下呼吸亮弧以系统前景色绘制，因此在高对比度模式中仍能看到 loader 动画。它是 `aria-hidden` 的，名称由渲染点提供。 `appearance="step"` 以实心勾表示完成、空心圆表示等待。 |
| `ConnectionIndicator` | 行内连接恢复控件，覆盖断线、重试与已恢复三种状态。 |
| `DisclosureRow` | 24px 紧凑折叠行，标题与内容左右排列。标题行默认使用 tertiary，悬停时使用 secondary；文字与图标继承该颜色，不受能否展开及开合状态影响，调用方可提供功能专属覆盖。语义状态色保持显式指定。收起时悬停预览向下箭头，展开后持续显示向上箭头；不可展开但处于展开状态的行保留其图标，没有开合控件。`headerAccessory` 将独立内容放在折叠触发区域和流光之外；有此内容时，标题行收窄到内容宽度。外层 `DisclosureAccessoryProvider` 提供的内容位于标题行与该内容之间，展开的正文不会收到它。处于此类 provider 之下时，标题行止于自身内容；设置 `expandOnRowClick` 后，标题所在行的空白处属于标题行：点击可开合该行，悬停时显示该行的悬停状态，包括调用方为该行设置的悬停样式。点击不开合的行只在标题行的内容上显示悬停状态。标题行带有 `data-disclosure-row`，调用方可用它提高行、前导图标与标题覆盖类的选择器优先级。 使用浅层 prop 比较进行 memo；内容未变时，保持回调与 React 节点 prop 的引用稳定。 |
| `DisclosureAccessoryProvider` | 向子树中的折叠行提供附属内容，无需经由各行的所有者传递；嵌套的 provider 替换外层内容，`null` 表示不提供。`DisclosureRow` 在标题行之后的位置显示该内容。无论该位置是否有内容显示，标题行都止于自身内容，因此它紧随摘要，过长的摘要先被截断。该位置不显示任何内容时（包括插槽出口的各条目都不渲染内容时），它及其前方的间距都不占空间。内容未变时，保持所提供节点的引用稳定。 |
| `InspectButton` | 带检查图标的胶囊按钮，用于在过程行的展开内容下方打开其检查器记录。它默认隐藏，直到任一 `[data-inspect-scope]` 祖先被悬停或自身获得键盘焦点；仅触摸设备上始终可见。调用方提供本地化的 `label`。 |
| `AnimatedRows` | 带键列表的位移动画：移动为 200 ms，进出淡变为 100 ms。列表内发生指针或键盘输入后才启用，遵循减少动态效果设置，加载或替换视图时直接完成。只有同时与列表和浏览器窗口相交的行才做动画，所有行仍保持挂载。为行标记 `data-row-key` 并传入对应的 `rowKeys`，为父容器设置定位以承载不可交互的退出层；`role` 和 `label` 由调用方提供。 |
| `useRowDragPreview` | 使用不可交互的离屏行副本生成原生拖拽预览。可选的 `inheritedProperties` 列表指定离屏包装层需要复制其计算值的 CSS 自定义属性；省略时不复制。列表引用需保持稳定，因为替换列表会清除活动预览。未列出的自定义属性按预览所在位置的正常继承规则生效。传入设置表面底色的类名；拖拽来自子级手柄时，将行元素传给 `start`；`clear` 和卸载会移除副本。 |
| `TextShimmer` | 同一道高光从左到右扫过一行的标题、分隔符、摘要与后缀：首次等待 300ms，扫动一秒，再静止 500ms。遮罩覆盖内容宽度，并限制在可见行宽内，相对垂直方向倾斜 15°，峰值区域平坦，两侧柔和渐隐。移动的装饰层始终裁剪在行内，不会扩大可滚动区域。底色继承调用方的颜色，包括悬停变化；主题提供半透明高光。图标和箭头放在 `TextShimmer` 外，只有文字和分隔符参与扫光。字符串子节点沿用稳定的文字接口；嵌套的 `TextShimmer` 共用外层动画。活动期间组合子节点渲染两次，因此不得带副作用或元素 id。分隔符标记 `data-shimmer-decoration`，让填色参与扫光。`DisclosureRow` 将 `contentClassName` 传给文字区域，将 `contentLayoutClassName` 传给内部布局。惰性装饰副本不参与交互、选区和无障碍访问；文字更新保留动画，减少动态效果模式保留静态底色。 |
| `Modal` | 页面遮罩之上的居中对话框。嵌套对话框可通过 `onKeyDownCapture` 在文档级 Escape 处理器之前拦截按键。 色层与弹窗淡入，背景模糊始终完整生效，并遵循减少动态效果偏好。调用方已模糊源页面时设置 `backdropBlur={false}`。`tone="warning"` 在标题中显示橙色警告图标，并移除正文额外的顶部间距；其他弹窗的间距保持不变。 |
| `RiskConfirmation` | 以显式复选框把关的敏感操作确认，采用共用的警告标题布局。 |
| `Tooltip` | 锚定在克隆子元素上的悬停与键盘聚焦提示；可选的 `delayMs` 控制悬停延迟，`focusDelayMs` 控制键盘聚焦延迟，均默认为 0 毫秒。可通过 `portal` 渲染到外层，避免被容器裁剪，或受祖先层叠上下文限制其 z-index。 |
| `HoverCard`、`HoverCardGroup` | 可阅读、可选带复制按钮的悬停预览；物理列表可选择让卡片共享首次显示等待，并互斥显示。紧凑卡片出现在锚点结束一侧；会超出视口结束边缘、而开始一侧放得下时出现在开始一侧，例如窗口末端面板中的行；`side="start"` 将卡片固定在锚点开始一侧而不翻转到结束一侧，`gap` 覆盖默认的 8px 锚点间距，`surface="theme"` 使用应用当前的浅色／深色主题底面与阴影而非默认深色悬停底面。两侧都放不下时出现在锚点下方，与锚点的开始边缘对齐，下方放不下则出现在上方，因此不会盖住锚点；高到上下都放不下的卡片留在视口内，位于底部结束一角。它由 CSS 锚点定位放置，卡片跟随锚点时不需要脚本测量；Firefox 解析锚点位置时不计入祖先元素的 transform，锚点位于带 transform 的祖先之内时，紧凑卡片在 Firefox 中的位置会偏移。 |
| `DraggableImage` | 通过显式传递与反馈回调提供原图拖放。 |
| `DropZone` | 覆盖一个视口矩形的放置目标，用于从应用内部开始的拖拽；拖拽进行期间，owner 通过其文档 portal 渲染它。该区域只绘制其卡片：卡片四边各内缩 8px，显示 owner 的图形和本地化标签，并在指针位于该区域上方时取强调色。一次拖拽同一时刻只显示一张卡片：指针位于另一个区域上方时，区域隐藏自己的卡片，因此屏幕上的卡片指明在指针处松开会执行的操作。该区域取消 `dragenter`、`dragover` 和 `drop`，阻止其传播，并把 `dropEffect` 设为 `copy`，因此拖拽来源的文档级处理器收不到其中任何一个事件。`quiet` 只在指针下方显示卡片，用于卡片会遮住所覆盖内容的区域；`raised` 在矩形重叠处把该区域叠放在其他区域之上。区域元素带有 `data-drop-zone`，因此在 `dragstart` 时对页面做命中测试的 owner 可以略过已显示的区域。 |
| `ImageLightbox` | 共享图片浮层，支持焦点恢复与 Esc 关闭。 |
| `usePointerGrace` | 可取消的延迟关闭，让指针能够跨越触发控件与卡片间的空隙；卸载时清除待执行定时器。 |
| `useRetryMenu` | 在展开的菜单中保留可用选项，并在底部显示重试进度。 |
| `useRetryNotice` | 手动重试时保留提示，按钮原位转圈。再次失败时显示短暂提示。 |
| `FailureNotice` | 灰底行内提示，可提供原位显示加载动画的重试按钮。可展开的诊断摘要单独显示在按钮上方。 |
| `Toast` | 顶部居中的瞬时横幅，保持时长由所有者的 `holdMs` 决定。 |
| `SettingsForm`、`SettingsValueField`、`SettingsSecretField` | 插件设置页的框架与控件：框架以 `labels` 接收文案，只在按钮点击时保存，卸载即丢弃；外层页面管理首部间距时，`flushStart` 去掉首个直接子元素的顶部内边距；值字段显示暂存文本以及已覆盖标签和重置；密文字段每次为空，请求浏览器不要自动填入已保存的密码，只报告是否已配置。 |
| `SettingsFormModel`、`settingsNumberField`、`settingsTextField` | 这类页面背后基于设置 scope 的暂存编辑模型：草稿先暂存、保存时写入，字段是否被覆盖看用户层是否含有它，未落地的保存保留草稿。 |
| `JsonTree`、`JsonBlock` | 只读 JSON 查看。 |
| `MarkdownText`、`MarkdownDelegateProvider`、`CodeBlock`、`FenceCodeBlock`、`FenceMathBlock` | 不可信 GFM 与 TeX 数学、owner 委托的 HTTP(S) 导航与围栏渲染，以及高亮代码。`CodeBlock` 可通过 `lineNumbers` 开启行号；复制的源码不含行号栏，`contentRef` 则向需要把稳定源码包装节点用作滚动区的 owner 提供该节点。调用方提供自己的语言与复制工具栏时，设置 `showHeader={false}`。`diff` 与 `patch` 围栏按标记列划分行，按侧边栏文件 diff 的样式给新增、删除行上色，并按文件头写明的语言分别对该文件的删除侧与新增侧做语法高亮，因此源码 diff 保留语法颜色；标记列仍保留在复制的源码里。`CodeBlock.diff` 对任意 `lang` 强制开启（`true`）或关闭（`false`）这些行。`MarkdownDelegateProvider.renderCode` 按 `MarkdownDelegateFenceInfo` `{ lang, code, streaming, meta }`（`lang` 已转小写，`meta` 在存在时为 info string 其余部分）渲染每个带语言且有内容的围栏，包括 `math` 与 `diff` 围栏；无语言或无内容的围栏保留内置块。有 `renderCode` 时，每个这样的围栏渲染在一个块级外框里，由外框承担该围栏与相邻块之间的上下间距，外框内的代码块与展示公式不带外边距；没有 `renderCode` 时，围栏不加外框。`FenceCodeBlock` 把围栏正文渲染为代码块，可选 `diff` 开关；`FenceMathBlock` 把 `math` 围栏正文渲染为展示公式；二者即文档在没有 `renderCode` 时使用的内置块。 |
| `DetailDocument`、`detailDocumentState`、`useDetailDocumentLabels` | 用于较长 Markdown 描述（例如插件的详细介绍文档）的区块，本身不带标题：加载期间显示三行骨架屏，随后显示文档、带重试按钮的灰底错误提示，或在没有文档时不显示任何内容。文档高度超过 `min(560px, 60vh)` 时，在可通过键盘聚焦、由 owner 的标题命名的区域内滚动。文档中的原始 HTML 会被省略。相对链接保持为文本，只加载 owner 的 `images` 解析器接受的图片或绝对 HTTP(S) 地址的图片。`detailDocumentState` 把 owner 的读取结果映射为显示状态，`useDetailDocumentLabels` 根据翻译后的字符串构建引用稳定的标签。 |
| `useClipboardCopy` | 复制当前文本并显示一秒成功反馈，阻止写入期间及成功反馈期间的重复操作，卸载时清除重置计时器；迟到的写入结果不会更新已卸载控件。 |
| `UserMessageBubble` | 定义用户消息的背景、圆角、内边距、字体和换行规则。传入 `fit` 后，气泡贴合文字或行内标签排版后最宽的一行。直接传入的字符串、`UserTextRun` 和 `ReferenceChip` 都保留缩进、制表符和连续空格。每段文本在 12,000 个 UTF-16 码元以内时，测量宽度会排除行末空格。更长的文本用一个 Range 整段测量，宽度可能包含行末空格。尺寸、内容或字体变化时，`UserMessageBubble.Group` 在同一帧内先测量所有受影响的气泡，再统一平移。 |
| `UserTextRun`、`ReferenceChip` | 行内纯文本和引用标签或按钮。浏览器标签页引用只在鼠标悬停时显示点状下划线，键盘聚焦时显示焦点框。`renderIcon` 可用传入的尺寸和类名渲染装饰性图标。 |
| `CommandText` | 可选中的命令或参数文本；仅横向溢出时添加具名的键盘聚焦目标。 |
| `TerminalBlock`、`ReadBlock`、`DiffBlock`、`SearchBlock`、`WebBlock` | 与各类工具结果意图对应的 agent 输出卡片。 |
| `icons/*`、`FishLogo`、`BrandWordmark`、`ReferenceIconRegular`/`ReferenceIconMedium`、`LinkIconRegular`/`LinkIconMedium` | 字形与品牌标识。`IconDragHandleOutlineRegular`/`Medium` 以三条横线表示可拖动的排序手柄；`IconDragDotsFillRegular`/`Medium` 在 8×14 的框内绘制六个圆点，用作整行可拖动的行旁的拖动标记。`IconFilesDiffOutlineRegular`/`Medium` 画两页叠放的文件，前页带上加下减，表示一组文件的变更。思考图标的轨道在 16px 视口内保留内边距。“更多”入口使用的 `IconAppsAddOutlineRegular`/`Medium` 接受 `compact`，在卡片尺寸下让方块更靠近。`IconCursorOutlineRegular`/`Medium`、`IconKeyboardOutlineRegular`/`Medium`、`IconScreenshotOutlineRegular`/`Medium` 和 `IconWindowOutlineRegular`/`Medium` 分别表示指针操作、键盘输入、屏幕截图和应用窗口，`IconTerminalOutlineRegular`/`Medium` 绘制带外框的终端提示符，`IconAgentsOutlineRegular`/`Medium` 绘制前景机器人与后方副机器人轮廓，用于 subagent 与团队界面。`IconQuoteOutlineRegular`/`Medium` 绘制左侧前引号加右侧两短行、下方两整行的引用文本图标，用作把文本引用到草稿的图标按钮。`IconCubeOutlineRegular`/`Medium` 画一个等轴立方体，表示工作区的环境。`IconGitBranchOutlineRegular`/`Medium` 画一条连接两个节点的主线，另一条线从第三个节点弯入主线，表示 Git 分支和工作树。`LinkIconMedium` 用于 14px 的可点击链接分类及已知站点标记。 |
| `PermissionIconReadOnlyRegular`/`Medium`、`PermissionIconWorkspaceWriteRegular`/`Medium`、`PermissionIconFullAccessRegular`/`Medium`、`PermissionIconAutoReviewRegular`/`Medium`、`PermissionIconAutoReviewOffRegular`/`Medium` | 只读、工作区写入、完全访问与自动审查选项使用的权限模式图形；`Off` 图形是表示审查未发生的带斜线自动审查盾牌。 |
| `PluginArtworkTerminal`/`Loop`/`Subagent`/`Search`/`Default` | 固定配色的 36×36 插件插画；`Terminal` 为插件卡片和侧边栏开始页入口提供浅蓝色提示符。`Default` 用于没有自有插画的插件。def id 按实例生成，同一插画可在一页中安全重复。 |
| `GuideArtworkBrowser`/`Files` | 固定配色的 36×36 浏览器与文件夹插画，用于侧栏引导入口。 |
| `FileTypeIcon`、`classifyFileType`、`fileExtension` | 按类别着色的 28px 文件或文件夹图形，以及它背后共享的不区分大小写文件名映射。代码与配置文件使用细分的全彩技术图形；链接前置图形使用 `LinkIconMedium`，图片内容使用图片预览。 |
| `languageForPath`、`CODE_HIGHLIGHT_EXTENSIONS`、`useCodeHighlighter` | 代码预览与 diff review 共用的惰性逐行 token 高亮。文件名 grammar 选择再导出自 `@deepseek-ai/dsh-util-code-language`，即 read 卡片持久化短 id `lang` 提示背后的同一张扩展名表。 |

有四组容易混淆：

- **`Tag` 与 `Pill`。** 11px 胶囊尺寸的只读徽章用 `Tag`；胶囊可选中（`active` 与 `onClick`，视图切换与筛选器就是这样用的），或者必须落在 24px 文本行上时用 `Pill`——`TerminalBlock` 把退出状态渲染成静态 `Pill` 正是后一种情况。这里尺寸和是否可交互同样是判据，两者不可互换。
- **`Pill` 与 `SegmentedControl`。** 一排 `Pill` 是一组彼此独立的 chip——每个各自开关，可以同时激活多个。`SegmentedControl` 是在几种互斥模式中选一，画成带一个指示块的 tablist，并自带 tab 键盘模式（方向键在分段间移动，只有选中项在 Tab 序列里）；模型设置页的新增卡片就用它切换两张表单。
- **`DisclosureRow` 与卡片。** 该行以固定 24px 把标题与内容左右排列。把名称叠在描述之上的卡片是另一种布局，属于功能包——`ui-plugin-manager` 的 `CardHead` 是先例。
- **`FoldToggle` 与对外导出面。** 它是包内组件，未导出；输出卡片用它做头尾折叠。

需求确实特殊时，在自己的包里写自己的组件没有问题。不可以的是复制这里已有的控件——而当第二个包需要同一个控件时，它就该住进本包。

### 控件与图标

共享的菜单与导航图标按图形分别保留视觉内边距；`size` 仍表示 SVG 框，而非实际绘制轮廓。编辑与归档的轮廓在缩放时保留所选描边粗细。圆形信息与勾选图标使用和同级状态控件相同的内缩圆环；沿用的 `IconCheckCircleFill` 名称保持空心圆环勾选的外观，并遵循所选描边粗细。

上面的目录说明每个导出的用途；本节讲 props 本身看不出来的行为。产品图标名称不含画板尺寸，以 `Regular` 或 `Medium` 结尾。`size` prop 控制渲染尺寸。描边路径使用 `non-scaling-stroke`，Regular 保持 1 CSS px，Medium 保持 1.3 CSS px。填充轮廓（包括混合图标中的填充部分）仍随几何缩放，不受 stroke-width 变化影响；固定描边结论不涵盖这些部分。共享菜单通过 `Menu.module.css` 将图标渲染为 14px，紧凑列表为 12px；这些是渲染尺寸，不是固定描边宽度。具名组件让所选线重在导入处可见；描边几何由组件库拥有，而不是由消费方 CSS 覆盖。每个产品图标渲染一个 `<svg>` 框，其中包含一个引用对应 `dsw-icon-<glyph>-<weight>` symbol 的 `<use>`，例如 `dsw-icon-search-outline-regular`，并在 `data-icon` 中写出该 id。`ICON_SYMBOLS` 保存每个 symbol 的默认 SVG 文档；ui-theme 据此渲染文档的图标 sprite，缺少对应 symbol 的图标不渲染任何内容。通过 `<use>` 引用的图形会从使用处继承 `currentColor` 与 CSS 变量。`IconPackageAddOutlineRegular`/`Medium` 绘制带加号的包，用于安装包的操作。`IconArrowBigUpOutlineRegular`/`Medium` 绘制向上箭头加深色横条，用于更新操作。`IconEnableFillRegular`/`Medium` 共用实心弹簧状轮廓，带有 0.8 单位的外沿，使用居中的 21 单位视口；外沿随轮廓缩放，不随产品线重变化。它们绘制启用标记，`IconDisableOutlineRegular`/`Medium` 绘制圆圈减号，用于成对的启用与停用操作。每个产品、引用、链接与权限图形都会有意保留两种线重导出，即使当前产品只使用其中一种，也让调用方无需再次扩展 API 就能选择强调程度；仅填充的成对图形外观相同。`IconMailReadOutlineRegular`/`Medium` 使用打开的信封，`IconMailUnreadOutlineRegular`/`Medium` 使用带未读圆点的闭合信封。`IconWarningOutlineRegular`/`Medium` 使用圆形；`IconWarningTriangleOutlineRegular`/`Medium` 使用圆角三角形。`IconEyeOutlineRegular`/`Medium` 绘制带瞳孔的睁眼，`IconEyeOffOutlineRegular`/`Medium` 在同一轮廓上加一条斜线，用于成对的显示与隐藏开关。`FishLogo` 与 `BrandWordmark` 填充品牌 slot。`FileTypeIcon` 渲染传统的 28px spreadsheet、folder、HTML、image、Markdown、generic、PDF、PPT、video 与 Word 图形，并为现有 48 个代码和配置类别使用导入的方形技术图形。该导入只替换图形：资源包中额外的类别不会扩展 `CodeFileType`。`classifyFileType` 按完整文件名、前缀、后缀、可选项目上下文、扩展名的顺序匹配；React 文件名优先于 TypeScript/JavaScript，Angular 后缀优先于基础扩展名，只有传入的项目文件包含带 `flutter:` 的 `pubspec.yaml` 时 Dart 文件才使用 Flutter。Markdown 与 SVG 仍分别使用传统 Markdown 与图片图形。表格映射包括 CSV、TSV、Excel 工作簿与模板、OpenDocument 表格和 Numbers；KEY 映射为幻灯片，RTF/ODT/Pages 映射为文档。`fileExtension` 为相邻元数据 label 暴露同一套 basename 与最终点号解析。传统图形使用实色分类底板、白色标记和半透明白色折角；通用代码图形使用尖括号与斜线，保留原图 1.35px 描边；通用文件使用灰色底板与较深灰色折角。调用方可通过 `--dsh-file-type-icon-color` 覆盖底板颜色。全彩技术图形是明确例外，会保留其内嵌调色板。所有图形都是装饰性的，不自带 label。`LinkIconMedium` 是可点击产物链接的前置图形——地球、文件夹、代码、图片、文档或纸张，`url` 链接的 `href` 指向已知站点时则改用该站点自己的标记——转写内容常引用的开发者站点（GitHub、GitLab、npm、PyPI、Stack Overflow、MDN、Wikipedia、Hacker News、YouTube、X、Bilibili、知乎、掘金、CSDN），以及主流搜索、视频、社交、购物与参考资料站点（Google、百度、DuckDuckGo、TikTok、Netflix、Spotify、Facebook、Instagram、Reddit、Telegram、WhatsApp、微信、QQ、微博、淘宝、速卖通、eBay、Quora、V2EX、Apple）——`classifyLinkPath` 把共享文件类型折叠进原有六类词汇。`ConnectionIndicator` 可渲染警告色的断联操作（常驻重试图形指明重试动作，断联文案由持有方提供）、与文案使用相同警告色的共享 ongoing loading 加一至三个点以独立于 retry 时序的 500ms 节奏推进的连接中状态，或成功色的恢复状态。点击任一警告状态都会请求立即重连；没有任何悬停交互会改变文案。药丸出现时淡入、卸载前淡出 150ms，宽度随当前 label 自适应。它的持有方提供可见性、恢复驻留时间、本地化 label 与立即重连回调；该原语不使用原生 title tooltip。`useAnchoredMaxHeight` 将底部锚定浮层限制在可见视口内；过大的面板保留近端边距，不会滑出该边缘。portal 模式的 `Menu` 按布局视口限制卡片高度，固定页脚位于内部滚动区域之外；子卡片使用各自的 body portal，父级滚动不会裁剪它们。`HoverCard` 在框架发布的顶部占用量上增加 20px，原生全屏时保留 20px，普通浏览器中沿用自身的最小边距；锚点位于该顶部区域内时，卡片不会被推到低于锚点底边加自身间距的位置。`HoverCard` 通过指针离开宽限期让采用 portal 的预览在跨过锚点间隙时仍可触及，并可通过 `copyText` prop 提供复制按钮。触摸进入不会打开预览，也不会拦截锚点操作。鼠标进入要求存在可悬停的指针设备；键盘聚焦不依赖该能力。其 `preview` 变体使用 anchor 或 `widthAnchorRef` 元素的宽度减去 48px，左右各内缩 24px，并在视口内放置于行的上方或下方。浮层避开框架顶部保留区（位于顶部区域内的锚点下方时除外），高度最多 420px，会跟随内容及 anchor 尺寸变化；Escape 或通过鼠标和键盘激活锚点可将其关闭。整个浮层的淡入和淡出各持续 100ms；关闭中的浮层停止接收指针输入，淡出后卸载。在淡出期间移回锚点可恢复显示。减少动态效果偏好会禁用过渡动画。只有启用复制时才必须提供复制标签。`HoverCard` 与嵌套的操作提示独立显示；使用 `Tooltip.portal` 将小气泡置于卡片上层。可见的嵌套 `Tooltip` 只隐藏外层 tooltip，不隐藏悬停卡片。`Toast` 使用调用方的 `holdMs` 同时控制淡出延迟与停留加淡出的总时长。`holdMs` 未变时，父组件重渲染不会重启该生命周期；完成时调用最新回调，完全淡出的操作不能接收输入。新的组件 key 会重新开始横幅周期。 portal 模式的 `Menu` 通过 CSS Anchor Positioning 跟随触发元素，并按布局视口限制尺寸。每个候选位置都保留 12px 布局视口边距，并将框架浮层起点作为顶部下限；按指针定位的上下文菜单顶部保留 12px。首选位置放不下时，CSS 尝试横向调整或相反方向，最后使用窗口内的回退位置。浏览器缩放和平移时，菜单随页面移动，可以超出视觉视口，包括键盘打开时。内部滚动、菜单关闭和焦点恢复保持独立。`Menu.autoFocus` 聚焦首个启用项，支持上下方向键与 Home/End 导航，并在 Escape 时聚焦 anchor 内的第一个按钮；操作菜单可显式启用。

`Tooltip` 在悬停或键盘聚焦时读取锚点位置，再根据 `ResizeObserver` 提供的边框盒尺寸调整气泡。首次定位前保持隐藏，优先使用指定方向，再尝试相反方向和垂直于该方向的两侧；只要某一侧容得下，就沿锚点平移而不遮挡锚点。左右放置保留 10px 间距，上下放置使用 `gap`（默认 8px）。宽高限制在视口内并保留 12px 边距；文本自动换行，超出视口高度的内容在固定气泡后可滚动。若所有方向都放不下，则使用稳定的视口内回退位置，可能遮挡锚点。视口尺寸变化会重新读取锚点坐标，标签尺寸变化则复用坐标；定位不会同步测量气泡，也不会触发 React 渲染。 触摸按下会关闭未固定的提示，且不会触发悬停提示，包括触摸后的兼容鼠标事件。只有 `(any-hover: hover)` 表明存在可悬停的输入设备时，鼠标进入才会打开提示，从而排除 iOS 因已点击图标变化而生成的鼠标进入事件。仅有触摸输入的设备仍可使用键盘聚焦提示和显式点击打开的说明。信息按钮可显式启用 `openOnClick`，通过鼠标或触摸点击固定气泡供阅读，并将内容关联为锚点的无障碍描述；再次点击、Escape、Tab 或外部 pointerdown 会关闭。普通操作按钮在触摸点击时直接执行操作，不显示 Tooltip。可选的 `onlyWhenClipped` 只在气泡即将显示时锚点或其内部某个 HTML 元素横向溢出才显示气泡，因此重复被省略号截断文本的标签只在能补充信息时出现。

<a id="rendering-agent-output"></a>

`HoverCardGroup` 为一个已挂载的物理列表持有私有状态。设置 `grouped` 的 `HoverCard` 共享首张实际显示卡片的等待：在同一次指针交互中，后续卡片立即替换当前卡片。列表与其当前活动的 portal 卡片构成一次指针交互：指针可进入卡片阅读或复制，再返回其他列表项并立即替换卡片。指针离开两者后，共享等待在活动卡片通过原有指针宽限及关闭生命周期关闭时重置；分组不另设计时器。列表没有活动卡片时，指针离开便立即重置等待。指针位于列表外时，通过键盘聚焦打开行内卡片不会让下一次指针进入跳过等待。互斥显示也包括正在淡出的预览：普通预览关闭保留淡出，但分组内替换会立即移除前一张卡片。未设置 `grouped` 的卡片保持独立。`as="span"` 保留行内文本容器。

锚点的祖先变为 inert 或隐藏时，已打开的悬浮卡片立即关闭。

### 渲染 agent 输出

纯 Markdown 工具 `formatQuoteText` 规范化 CRLF 和 CR 换行符，再为每行添加 `> ` 前缀。

`MarkdownDelegateProvider` 挂载期间可通过可选的 `selectionRef` 提供 `readText(source, range)`。传入已校验且位于单个文本来源内的 DOM 选区。空选区或超出该来源的选区返回 `null`。读取时还原选中内容的 GFM 和 TeX，保留原始链接和图片地址、代码围栏信息及完整的引用标记。部分选中链接或公式时会包含整个链接或公式。选中的代码保留围栏，单个段落内的短语使用行内 Markdown。读取时跳过非正文控件，不写入剪贴板。

最近的 `MarkdownDelegateProvider` 提供可选的 `openExternalLink` 和 `openFile` 导航回调。嵌套 Provider 替换外层能力，回调变化无需重新构建 Markdown 即可到达已渲染链接。其 `openFile` 使本地 Markdown 链接在落定后可点击。路径支持百分号转义、`#L24` / `#L24-L30` 片段或 `:24` / `:24-30` / `:24:5` 后缀。范围定位到起始行；列号会被移除但不参与定位。有片段时不解析后缀。零、超出安全整数范围的值、倒序范围及不支持的片段只打开文件，不指定行号。文件名中的字面 `?`、`#` 和数字冒号后缀必须百分号编码。含反斜杠且无 URL 协议（盘符不算 URL 协议）的目标，若不含 `/`，或在字母或数字前有反斜杠，即为 Windows 路径。此类路径保留所有反斜杠（包括标点前的反斜杠），仍会解码字符引用，因此 `D:\repo\.github` 不会被读作转义的 `.`。悬停提示使用解码后的路径，并在标签为空时提供可访问名称。回调接收该路径和可选行号；标签与文件图标保留。不传回调时，本地链接仍为文本。查询串、格式错误的转义和控制字符不会传给文件打开器。

明确的 `./`、`../`、斜杠或反斜杠开头的路径（包括 UNC），以及 `C:/work/file.ts` 这样的 Windows 盘符路径优先于 URL 解析。其余目标若能被绝对 URL 解析器接受，就保留为 URL：`index.ts:24`、`Makefile:12` 和 `localhost:3000` 均为链接，不补协议，也不预先检查能否打开。文件引用使用 `./index.ts:24`。其他目标视为路径。正文链接禁止 `javascript:`、`vbscript:`、`data:` 和 `blob:`；其余可解析的协议保留原生导航。HTTP(S) 链接保留委托导航和修饰键点击行为。不添加点击后的失败提示。渲染出的外部链接抑制原生链接拖拽，并与本地文件链接按钮一样在多击或存在非折叠文本选区时忽略点击激活，以便顺畅拖选跨越链接的正文。

`MarkdownText` 渲染不可信的 GFM 与 TeX 公式、阻止不安全的链接与图片，并可把已解析的文件提及转换为显式控件。复制位于同一个 `MarkdownText` 文档内且包含已渲染公式的选区时，每个完整公式会以 TeX 源码同时写入剪贴板的纯文本和 HTML 格式，行内公式用 `$…$` 包裹，展示公式用 `$$…$$` 包裹。删除线需要 `~~`；单个 `~`（如 `10~20`）保持字面文本。星号加粗在汉字之后、标点之前可以开启，在标点之后、汉字之前可以闭合，因此 `针对**“重连速度”**，` 与 `**注意：**内容` 无需在标记两侧加空格也能加粗。裸 URL 在非 ASCII 标点或符号（如 `。`、`，`）前结束，紧随其后的中文正文不会并入链接。外层 `MarkdownDelegateProvider` 会接收普通点击产生的已净化 HTTP(S) URL；带修饰键的点击和 Provider 外的链接保留原生外部 anchor 行为。`omitHtml` 不渲染原始 HTML，而不是将其显示为原样文本，用于为 HTML 渲染器编写的文档。当 owner 传入 `pathImages` 词表时，本地媒体路径的图片目标只在落定渲染阶段重写为可展示 URL（与 file mentions 相同的流式门）；不传词表时本地目标保持惰性 alt 文本。重写后的图片支持 HTTP(S)、data、blob 及桌面端 `dsh-app://app/api/file`、`dsh-app://app/api/plugin-market/detail-file` 与 `dsh-app://app/api/plugin-manager/detail-file` 路由；正文直接书写的桌面端 URL 仍保持惰性。当段落中还有文字或其他内容时，独占一行源码的图片单独占一行，因此写在下一行源码的图注位于图片下方，软换行和硬换行都是如此。同段中位于这种图片上方或下方的文字与图片相距 8px（紧凑 Markdown 中为 2px）；从第二张这样的图片起，图片与它前面的内容相距 16px（紧凑 Markdown 中为 4px）。其他图片保持行内排版：与文字写在同一行源码的图片，以及只含图片的段落中的图片，后者并排显示。委托提供 `fileImages` 时，若段落中的元素只有两张或更多行内图片，上下相邻两行图片之间保持 16px（紧凑 Markdown 中为 4px），段落内的文字与图片相距半个段落间距，段落与相邻块之间的距离保持不变；带链接的图片，以及紧排列表项、表格单元格和标题中的行内图片（这些位置没有段落元素），不加这种间距。加载或解码失败后，图片替换为作者的 alt 文本；alt 为空时显示原始目标路径；`fileImages` 还提供本地化的失败提示前缀。图片源变化后可重新加载。每个挂载的图片会为解析得到的 Host `api/file` 地址追加 `load` 查询参数，因为浏览器在同一文档内会无视 `no-store` 复用相同 URL 的图片；因此覆盖后的文件在新渲染的图片中会加载当前内容，每次重新挂载都会重新请求该文件；Host 文件路由会把该请求重定向到当前文件版本的可缓存地址。回复流式输出时，它冻结已完成的块、按已完成行推进顶层未闭合 fence，并从保存的 Shiki grammar state 为该 fence 增量高亮。已完成的 token 行进入固定大小的 React 分组，后续分片只 reconcile 正在增长的分组；最终全量解析解决跨文档语法时，未变化的 fence 会保留该 DOM。`TerminalBlock`、`ReadBlock`、`DiffBlock`、`SearchBlock` 与 `WebBlock` 把对应的工具结果意图渲染为带复制控件、溢出处理及适用时 ANSI 处理的卡片。`WebBlock` 把带图片的搜索来源画成缩略图网格，每个缩略图连同下方的标题链接到来源页；缩略图加载失败时保留标题，图片的替代文本与标题不同时显示在图片框内；非 HTTP(S) 的图片地址不会被加载。`webImagePreviews` 为卡片之外的预览列出每个图块加载的地址，以及图块标题和 HTTP(S) 来源页。`JsonTree` 与 `JsonBlock` 以只读方式检查 JSON 值；`UserTextRun` 渲染不做解析的文本，`ReferenceChip` 渲染业务已解析的标签。显式传入 `onActivate` 后，胶囊成为可由键盘操作的按钮；重复指针点击和已有文本选区不触发激活，键盘激活仍然可用。标签继承所属容器的换行规则。识别和 JSON 变换由 [ui-conversation](../ui-conversation/README.zh.md#sent-user-text) 负责。

`MarkdownText` 在回复落定后排版公式；流式输出期间 TeX 源码显示为文本。展示公式用 `$$…$$` 或 `\[…\]` 书写。在可以开始一个段落的位置（包括引用块和列表项内），它一直延续到下一个结束定界符，可以跨越换行和空行，与代码围栏类似。第一个结束定界符必须位于行尾：如果其后还有文本，这些行按普通 Markdown 处理，段落内的 `$$…$$` 是行内公式，因此句子可以用 `$$x$$` 开头。在段落内部，从行首开始、结束定界符位于行尾且中间没有空行的公式是展示公式，并结束该段落。两个定界符还各自独占一行时，这些行可以不带公式所在列表项的缩进或引用块的 `>`，因此列表项下方未缩进的 `\[`、`x`、`\]` 是该列表项内的展示公式。起始定界符可以与所在列表项或引用块的标记同处一行，例如 `- \[`。作为标题全部内容的 `$$…$$` 同样是展示公式。行内公式用 `$…$`、`$$…$$` 或 `\(…\)` 书写，位于同一个段落、标题或表格单元格内，可以跨越不是硬换行的换行；不属于展示公式的 `$$…$$` 是行内公式。`$…$` 要求起始 `$` 之前和结束 `$` 之后都不是 ASCII 字母、数字、反引号或反斜杠（位于行尾的反斜杠除外）；起始 `$` 之后第一个未转义的 `$` 决定结果。因此 `$5 and $10`、`US$18`、`$HOME/bin:$PATH` 这类金额和 shell 变量保持为文本，`\$` 表示字面美元符号。只有恰好一个或两个美元符才是定界符：`$$$` 不开启任何公式，比起始定界符更长的美元符串会结束本次尝试，所以 `$ 1 $$ 2 $$ 3 $` 只排版 `2`。公式定界符之间的 Markdown 标记属于 TeX，所以 `` $$`1`$$ `` 是公式而不是行内代码，以 `-` 开头的公式行也不会开启列表。没有结束定界符的起始定界符保持为文本，其后的 Markdown 正常渲染。KaTeX 无法解析的公式的起始定界符同样保持为文本：源码照原样显示，不显示错误信息，其结束定界符可以开启另一个公式，所以 `$\frac{$ x $` 只排版 `x`。[已知限制](#known-limitations-and-deferred-work)列出了这些规则会误判的情况。

`MarkdownText` 默认为 `variant="body"`；`h1`–`h6` 标题使用 medium 字重（`500`）。次级内容使用 `variant="compact"`：其 13px 字号与 20px 行高跟随内容字号设置，各级标题保持同一字号并使用 medium 字重（`500`），段落与列表采用更紧凑的间距。正文、链接和代码均保持周围文字颜色（compact 下为 tertiary 色）；链接使用 medium 字重（compact 下为 regular）与 较浅的 dimmed 色的常态 1.5px 实线下划线，前置行内图标不带下划线。行内代码使用无边框的中性色底，随正文换行，每一行片段两端都保持圆角。正文裁掉行首开括号类标点的空白，并采用严格的避头尾规则。嵌套有序列表按层级依次使用数字、小写字母、小写罗马数字编号；段落之间与松散列表项之间间隔 12px，大于同一项内段落之间的 8px，其他块之间保持 16px。body 变体的引用块使用 secondary 文字色，左侧是一条 3px、两端圆头的竖线，竖线覆盖文字高度而不是整个行框。代码标题栏随代码块滚动。表格和公式仍然启用，使用周围文字的字号，并在可用宽度内横向滚动。两个变体共享解析器与流式缓存。 `textInteractionSource` 将已有根元素标记为文本选区交互的来源。

`CodeBlock.toolbarLabels` 启用共享代码卡片的标题栏和间距。`ReadBlock` 与 `DiffBlock` 使用相同的标题栏：tertiary 色的语言名称与文件名、secondary 色的复制与换行图标，以及悬停或键盘聚焦时的提示。语言缺失或不受支持时显示调用方提供的本地化代码块标题；混合语言的 Diff 也使用该标题。代码卡片共用字体和内容内边距；在两种主题下，标题栏和正文都使用相同背景。读取卡片的行号栏容纳返回窗口中的最大行号，Diff 底色覆盖完整可滚动行。换行按钮保留固定的无障碍名称，以 `aria-pressed` 表达状态；提示文本说明下一步操作。换行设置仅属于当前挂载的卡片，不改变复制的文本；代码围栏默认换行，读取和差异卡片则在启用换行前保留源码列位置。紧凑 Markdown 共用此工具栏、间距和代码字体排版，同时保留单色文本。源码预览传入 `toolbarLabels` 后，可用 `wrap` 跟随所属视图的换行设置，仅显示语言和复制图标；所属视图的 CSS 保留源码布局。

`DiffBlock` 按行比较新旧内容。它显示实际增删行及两侧最多三行中性上下文，用 `⋯` 分隔远距离改动，工具摘要的统计不计入共享上下文。卡片在差异正文后结束。若一个片段需要超过 256 次行新增或删除，则停止精确比较；该片段按完整新旧内容显示和统计为粗粒度替换，包含共享行。复制包含完整显示 diff 及其前缀。末尾换行视为行终止符；仅末尾换行不同不会显示为改动。

`JsonTree` 把折叠字符串限制为 `collapsedStringLines` 行（默认三行）。展开后显示原始文本、保留同级逗号，并限制在窗口与外层滚动容器内；尺寸变化和祖先滚动事件会更新此限制。行复制反馈独立于 JSON 值渲染更新；尚未完成的剪贴板写入不会更新另一行或已卸载的树。

`ImageLightbox` 是共享原图浮层，支持焦点恢复与 Esc 关闭。与 `Modal` 相同，其遮罩不覆盖 Windows 顶栏，关闭按钮位于顶栏下方 20px。包内缩略图渲染器由调用方提供加载及失败文案。`HoverCard.inline` 使文件链接保持在文本流内，并使用共享菜单材质、键盘可见焦点，并定位在锚点下方而不遮挡锚点；`above` 改为优先放在上方，在优先的一侧放不下时使用空间更大的一侧。即使焦点位于其他位置，Esc 也会关闭已打开的缩略图；后续 Esc 按键继续传给 owner。`MarkdownDelegateProvider.fileImages` 提供已解码路径解析器与完整图片文案：消息落定后的图片链接支持悬停预览，独立图片支持点击放大。仅包含图片的链接保留单一导航目标。解析器仅恢复完整、未转义、独立成段且带明确图片扩展名的含裸空格本地图片引用；代码与有歧义的目标保持原文。 透明悬停区域连接锚点与弹层之间的视觉空隙，鼠标经过时不会激活下方内容。

`DraggableImage` 接收显式的 `fileDrag: FileDragActions`，受管理的 Markdown 图片通过 `MarkdownDelegateProvider.fileImages.fileDrag` 接收同一组回调。[文件拖放插件](../ui-file-drag/README.zh.md) 负责准备、传递与本地化失败提示；图片原语负责手势和取消。带资源引用的图片仅在主指针按下时准备，其他来源也可在悬停时准备。在图片内松开保留准备供下一次手势使用；指针移开释放未使用的准备，平移模式跳过准备。对于 Markdown 引用的图片文件，右键菜单、拖放资源地址和导出名使用同一个去掉查询串与片段的已解码路径。导出名取该路径的文件名。在准备完成前起拖会静默取消本次手势；实际准备失败才显示重试提示。受管理的 Web 拖放携带应用内令牌和指向插件所持 Blob URL 的 `DownloadURL`，不设置 `text/plain`。

### 本地化文案

这些原子组件无法读取应用 locale，因此每段面向用户的文案都必须通过 label prop 提供。`HoverCard`、`TerminalBlock`、`JsonTree`、`CodeBlock`、`MarkdownText`、`JsonBlock`、`ConnectionIndicator`、`Modal`、`DiffBlock`、`ReadBlock`、`SearchBlock`、`WebBlock` 与 `ZoomControls` 接收完整的本地化 label。本包不拥有语言回退；遗漏会导致类型检查失败，各功能会把带类型的 `t` 席位映射到 primitive 的 label 接口。

`Menu` 的 `anchorRef` 指定组件外部的触发元素，支持同一次提交中稍后挂载的元素，以及在两次打开之间替换的元素。打开的菜单在它之外的另一个弹出触发器（带 `aria-haspopup` 的控件）被激活时关闭，包括会拦截自身指针按下的触发器，例如共享右键菜单的按钮；`isExternalTrigger` 认领的触发器由所属弹窗自行处理。`autoFocus` 菜单通过键盘关闭时，会恢复到打开前仍在页面中的焦点控件。`anchorPoint` 接收客户端视口坐标，与 `event.clientX`/`clientY` 和 `getBoundingClientRect()` 一致。Safari 在菜单打开或坐标变化时将其转换为布局视口坐标一次，后续缩放和平移由 CSS 处理，不持续监听视口或测量矩形。`Menu.contextual` 从该指针位置定位而不避让顶部栏，并在弹窗内右键时关闭。右键弹窗没有实际渲染的 `role="menuitem"` 行时保持隐藏，包括旧 Slot 返回空内容的情况。结构化 `items` 按分隔线组预留图标栏；`footer` 与各子菜单独立计算分组。右键菜单的 `footer` 以分隔线开头时，直接使用该线，不再叠加边框。不透明的 `children` 保留原有布局；数据行后方的旧 Slot 保留其声明的首条分隔线。`exiting` 在淡出期间保留不可交互的弹窗；`returnFocus` 在异步准备后恢复原控件焦点。`MenuSurface.phase` 分别对材质层、直接内容和 macOS 背景淡入淡出，让材质层继续模糊页面。`MENU_TRANSITION_MS` 同时提供 CSS 动画与弹窗生命周期计时。普通下拉菜单不经过右键菜单的准备延迟。

`Menu.search` 在菜单项上方固定搜索框，打开时将焦点移入搜索框。设置 `skipAutoFocusOnTouch` 后，触摸打开时不会自动聚焦。调用方负责筛选菜单项并提供本地化的搜索标签。设置 `clearLabel` 会显示清除按钮，清除后焦点返回搜索框。在输入框内按 Enter 会激活滚动区中的首个可用结果。方向键会进入菜单项组，遍历其中可聚焦的按钮，包括子组件的控件和带禁用说明的菜单项。按 Tab 时，有清除按钮就先聚焦该按钮，再移到首个可聚焦的菜单项。没有可聚焦的菜单项时，从最后一个搜索控件按 Tab 会把焦点移回搜索框。即使没有渲染任何菜单项，弹层仍作为前台键盘交互层。`maxVisibleRows` 按行高限制滚动区的高度。

-----

行内链接保留图标完整布局框，按当前字体的大写字母高度中心定位，并保留段落内自然换行。没有说明的弹窗缩短标题至正文的距离；关闭按钮外框与正文及页尾操作共用尾端边缘，图标在较大的点击热区内居中。风险说明与确认勾选共用前导槽和文字起点。

<a id="understand-the-implementation"></a>
## 理解实现

`Button` 的 `md` 使用 H36/R9，`sm` 使用 H28/R6，包含描边控件。`outline` 变体保留 0.5px 透明边框用于布局，并通过内阴影绘制描边。描边宽度读取 ui-theme 随设备像素比更新的 `--dsh-hairline-width`，未安装主题时回退到 0.5px。功能样式通过 `--dsh-button-outline-color` 定制描边颜色，并保留边框宽度、透明边框颜色和 box-shadow。菜单与卡片遵循[共享圆角规则](../../../docs/web-styling.zh.md#corner-radii-and-settings-cards)；功能样式保留控件几何。

锚点变为 inert 或隐藏时，portal 菜单会关闭；右键菜单使用 `returnFocus` 提供的原始控件。调用方通过 `isExternalTrigger(node)` 指定外部控件，使其指针按下事件不触发外部关闭，而由自己的切换处理器处理。省略该 prop 时，锚点与菜单面板之外的按下事件都会关闭菜单，包括 `returnFocus` 目标上的按下事件。单独设置 `returnFocus` 只控制焦点恢复。右键菜单打开期间会将自身 ID 加入该控件的 `aria-controls`，关闭时恢复原值。其所属区域保留的内容继续挂载。

`Menu.listClassName` 独立控制菜单卡片样式，不影响入口容器，也适用于 portal 模式。内容从粘性定位的触发元素下方滚过时，通过 portal 渲染且优先向上展开的菜单仍与触发元素对齐。较高的 portal 菜单使用窗口内的纵向滚动空间时，仍保持与触发元素的横向对齐；只有卡片在该侧放不下时才调整横向位置。前置图标使用 `--dsw-alias-menu-icon` 文本色；破坏性操作图标保留错误色。普通菜单图标和选中勾使用 14px 框，紧凑变体保留 12px 框。线性图标使用 Regular 版本，使实际显示的描边固定为 1px。

子菜单父项显示向右箭头，可通过聚焦、点击或支持悬停的非触摸指针事件展开。菜单行上的 ArrowRight 进入其子级，不激活外部弹窗入口；ArrowLeft 与 Escape 将焦点还给父项。每个子级通过 portal 脱离父级滚动区域，优先向右展开，左侧能容纳时向左翻转，并采用根菜单相同的 visual viewport 限制与 WebKit 坐标归一化规则，在内部限高滚动。两侧均放不下时，点击或 ArrowRight 用子级及返回行替换当前可见的父菜单面板；仅聚焦时仍显示父面板。`submenuBackLabel` 提供该行的本地化文案；省略时使用调用方的父项标签配合向左箭头，返回操作不会选定父项。布局取决于可用空间，不取决于设备 UA；宽屏触控设备也可通过点击展开子级。调整窗口大小时保留已聚焦子项的 DOM 节点。JavaScript 悬停要求 `(any-hover: hover)` 与非触摸指针事件，所以主指针为触摸时，外接鼠标或笔仍可展开子级。兼容鼠标悬停事件不会展开或收起子级。指针宽限允许跨越卡片间隙；同级其他行会关闭原子级。宽限结束关闭子级时，仍在子级中的焦点会回到父项。父项被移除、禁用或其子项清空时，恢复根面板并取消该子菜单。留在被移除子级中的焦点会回到仍可用的父项、首个可用根菜单行或锚点；已经移到其他位置的焦点保持不变。

`useMenuSubmenu` 持有子级状态、焦点转换与指针宽限；`SubmenuPanel` 渲染 portal，`MenuRow` 统一组件行、数据行与子行的展示。根菜单文档监听通过 hook 的包含判定、当前列表与返回操作交互。子卡片以父卡片内一个不随列表滚动、与卡片同尺寸的锚点框为锚点，使用 CSS Anchor Positioning 定位。侧开卡片默认在父卡片右侧打开，间距 4px，顶边与当前父行对齐；放不下时 CSS 尝试左侧。hook 在打开、窗口尺寸变化、列表滚动和观察到尺寸变化时测量该行在父卡片内的偏移与子卡片的自然高度；卡片只在需要时上移，以留在布局视口内，并保留 12px 边距和框架顶部避让。`submenuNeedsPage` 比较子卡片的自然宽度与两侧空间；两侧都放不下时，激活的子菜单以单面板形式替换父页面，位于父卡片的位置，宽度至少与父卡片相同。双指缩放时子卡片和父菜单一样随页面移动。

`Menu` 将卡片材质交给 `MenuSurface`，自定义菜单也使用该组件。`MenuSurface` 转发 div 属性和 ref，采用透明填充及模糊，`compact` 使用较小圆角。默认相对定位使材质层限制在容器内；调用方的类可以设置 fixed 或 absolute 定位。macOS 上，不接收交互的底层通过 CSS 锚点跟随卡片，并随卡片卸载；该底层要求 Web 外壳隔离 body 的层叠上下文。功能类控制布局和层级，组件负责材质和外圆角（[菜单规则](../../../docs/web-styling.zh.md#component-rules)）。 模态遮罩保留黑色半透明填充，不模糊背景。

`MenuGroup` 渲染以本地化标题命名的 `role="group"` 区段，标题 id 由各实例独立持有。自定义菜单与列表框共用其标题字体、间距和吸顶定位。标题原位透明；只有 `data-stuck` 才启用主题在浅／深色模式下的 94% 不透明分组标题填充。`data-platform="darwin"` 以外的标题使用 `--dsw-radius-md` 圆角；外围菜单保留半透明材质。

将 `MenuGroup` 区段渲染为无内边距、无边框的滚动容器的直接子节点后，在普通 effect 中调用 `observeStickyMenuGroups(viewport)`。原生交叉观察与滚动区尺寸观察异步更新背景，不同步读取布局，也不注册滚动监听器。标题保持透明，直到观察结果确认分组跨过滚动区顶部；吸顶定位由 CSS 负责。

分组成员在初始化时确定。分组变化后（包括筛选）重新观察前必须清理，卸载时也必须清理。清理会断开观察器、忽略排队回调并清除受管理标题的 `data-stuck` 属性。没有直接分组的滚动区不会创建观察器。缺少 `IntersectionObserver` 或 `ResizeObserver` 时，标题仍通过 CSS 吸顶，但保持透明。

<details>
<summary>实现细节——点击展开</summary>

Markdown 链接图标保留完整图标框及内部留白。与前文的外间距大于图标到标签的内间距，正文链接仍可换行；链接下划线只覆盖文本，不经过图标。

本包只做一件事：提供零 cordis、零 slot 知识、仅经 `--dsw-*` token 设置样式的纯 React 原子组件，而所有功能专属的关注点（locale、会话数据、组合）都留在拼装它们的插件中。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/client/index.ts`](src/client/index.ts) | 原子组件公开导出 |
| [`src/client/markdown/`](src/client/markdown/) | Markdown 与数学公式流水线：micromark 解析、KaTeX 排版、增量流式渲染器、`CodeBlock`/`JsonBlock` |
| [`src/client/TerminalBlock.tsx`](src/client/TerminalBlock.tsx) | ANSI 转义解析（`anser`）与终端卡片渲染 |
| [`src/client/ReadBlock.tsx`](src/client/ReadBlock.tsx) / [`src/client/DiffBlock.tsx`](src/client/DiffBlock.tsx) | 读取与差异卡片 |
| [`src/client/SearchBlock.tsx`](src/client/SearchBlock.tsx) / [`src/client/WebBlock.tsx`](src/client/WebBlock.tsx) | 搜索与网页检索卡片 |
| [`src/client/icons/`](src/client/icons/) | 默认产品图标图形、其 `ICON_SYMBOLS` sprite 文档，以及引用这些 symbol 的与尺寸无关的 `Regular` 和 `Medium` 组件 |
| [`src/client/code-highlighting.ts`](src/client/code-highlighting.ts) | 共享的文件名 grammar 选择与惰性逐行高亮 |
| [`src/client/input-modality.ts`](src/client/input-modality.ts) | 全文档输入模态，发布到 `<html>` |
| [`src/client/plugin-artwork.tsx`](src/client/plugin-artwork.tsx) | 固定配色插件插画，SVG def id 按实例生成 |
| [`src/client/useAnchoredMaxHeight.ts`](src/client/useAnchoredMaxHeight.ts) | 底部锚定浮层的高度限制 |
| [`src/client/settings-form/`](src/client/settings-form/) | 设置页套件：基于设置 scope 的暂存表单模型、值字段与密文字段、表单框架 |

<a id="input-modality"></a>
### 输入模态

[`input-modality.ts`](src/client/input-modality.ts) 为 tooltip 跟踪输入，并在 `<html>` 上发布 `data-input-modality`，供菜单和侧栏使用。指针模态下，当前聚焦的控件带有 `data-dsh-pointer-focus`，供[主题焦点样式](../ui-theme/README.zh.md#understand-the-implementation)使用。`pointerModality()` 在指针输入后为 true，在任意按键后为 false，包括 IME（输入法）组合输入按键；`Tooltip` 据此决定聚焦时是否可以显示气泡。发布的属性保持 `pointer`，直到非组合输入的导航键（Tab、方向键、Home/End、PageUp/PageDown）到达，或非组合输入按键之后焦点移到不同控件。重新聚焦同一控件不会恢复键盘模态。指针输入、IME 组合输入按键和 window blur 都会清除待处理按键；没有待处理按键的焦点变化不改变模态。监听器与文档同寿命；从 Node 导入时不安装监听器。 焦点变化规则只观察传到 window 的事件；shadow root 内部不向外暴露这些事件的额外导航由组件负责。

### 流式 Markdown

回复流式输出期间，`MarkdownText` 增量解析：除末尾两个块外全部冻结为缓存的 React 元素，每个分片只重新解析其后的源文本尾部，因此每分片的工作量跟随尾部而非整个回复。末尾的顶层未闭合 fence 会保留已解析的 code node，只把最后一个已完成行与当前未完成行交给同一套 GFM grammar；闭合 fence 或有歧义的解析会回到普通尾部路径。高亮同样从保存的 Shiki grammar state 续接，并只发布新完成行与可变尾部。`CodeBlock` 把已完成行封入固定大小的 React 分组、复用更早的分组，并在代码与语言未变化时跨定稿保留整棵高亮树。定稿时的全量解析仍会解析跨过冻结边界的引用。

### 几何与溢出

输出卡片共享同一套几何模型：`white-space: pre` 并横向滚动，让按列对齐的内容保持对齐；超过 `maxLines`（默认 16）时折叠为头部切片加尾部切片，由展开按钮控制，长正文不会撑高卡片。`TerminalBlock` 通过 `CommandText` 让每条原始命令行可选中并横向滚动；提示符和状态保持固定。状态点始终对齐命令的第一个视觉行，包括命令自动折行时。只有横向溢出的文本以具名 group 进入 Tab 顺序，名称使用 owner 的本地化 `commandLine(line)` 标签。能完整显示的文本（包括 Jobs 中已换行的命令）不会添加 Tab 停靠点。尺寸、文本与字体变化会更新可聚焦状态，不改变滚动位置。`TerminalBlock` 把 ANSI 解析为 React span，并带逐行列缓冲处理光标移动，遵循行内擦除、制表位与字符宽度。宿主可按表层选择退出共享几何：把 `--dsl-terminal-command-whitespace` / `--dsl-terminal-line-whitespace` 重绑为 `pre-wrap` 让命令与输出完整换行且不横向滚动；`maxLines: Infinity` 为改用 `--dsl-terminal-output-max-height` 限高滚动的宿主禁用折叠；`copyText` 覆盖复制载荷（并让控件在任何输出出现之前就保持渲染）；`runStateDot: false` 在外围行已携带同一状态时省去状态点，并经 `--dsl-terminal-gutter` 收回其落区。`background` 默认为 false，透传调用的后台标志。后台调用的 `running` 表示启动调用进度：Start 显示该指示，回执使 `running` 变为 false，命令保持静态且不显示状态点或辅助标签。后台调用不显示输出、空输出提示、退出状态 pill 或默认输出 Copy 控件，显式 `copyText` 覆盖仍可使用。横幅分割线跟随渲染出的正文：正在流式输出的 running 卡片像已结束卡片一样把命令与文本分隔开。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

以下页面说明这些原子组件在客户端技术栈与设计系统中的位置。

- [ui-renderer](../ui-renderer/README.zh.md)——挂载组装后应用并绑定 slot 数据的 React 渲染器。
- [ui-tool](../ui-tool/README.zh.md)——拼装这些输出卡片的工具调用展示层。
- [ui-conversation](../ui-conversation/README.zh.md)——渲染 Markdown 回复与工具卡片的聊天界面。
- [ui-theme](../ui-theme/README.zh.md)——这些原子组件样式所依赖的 `--dsw-*` token 体系。
- [Web 样式](../../../docs/web-styling.zh.md)——Web 客户端组件的权威样式规则。

-----

`QuotePreview` 在 composer 与已发送消息之间共享紧凑 quote 摘录及其行内 HoverCard。单行摘录由 CSS 省略，无论是否被截断，每次悬停都会打开弹层，因此挂载 quote 时不读取布局。原文弹层按文本内容确定宽度，最大为 300px，并限制在视口内。两处均展示原文，除非所有者提供 `QuoteSummary`：此时行内摘录改为显示其 label 和 body，辅助技术以 title 和可选的 detail 代替 label 朗读，弹层显示其 title、可选的 detail 和 body。可编辑草稿可以提供本地化的整条 quote 删除操作。quote 加入最近的 `HoverCardGroup`，使原文弹层互斥显示。该 primitive 不负责识别或导航。

`MarkdownDelegate.getTriggerProps` 接收明确的文件、链接或原图目标并返回手势 props。文件路径与行号通过回调传递。文件引用可提供 `contextMenuProps`；`ImageLightbox.contextMenuProps` 转发原图手势。图片菜单持有焦点时负责 Escape 与 Tab，先返回预览再关闭预览。

<a id="model-experience"></a>
## 模型体验

无。该包是浏览器端 UI 插件层，不注册任何面向模型的内容。

#### KV Cache 影响

无；该包既不组装也不发送提供方请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>


这些限制说明原子组件在边缘情况下的行为；它们是当前包约束，不是组件路线图。

- **浏览器图片传递**：外部接收依赖 Chromium 的 `DownloadURL` 与接收应用；原生文件交付由 Desktop 提供。Web 令牌不跨窗口或标签页传递。不可读取的跨源图片保留浏览器原生拖动，链接内的 Markdown 图片及未配置 `fileImages` 的 Markdown 也保留原生行为；这些原生路径可能携带 URL。
- **Diff 搜索有上限，输入处理仍为线性**：编辑距离上限使大量改动的片段采用粗粒度替换，不再精确对齐。规范化、回退行及复制内容仍随输入大小增长；高度限制只约束可见行数，不限制这些分配。
- **已知站点标记是固定列表**：只有列名的主机解析为自己的标记，其余外部主机仍使用地球；要识别任意站点需要通过网络抓取它的图标。
- **流式期间跨边界引用解析被推迟**：定义落在增量冻结边界另一侧的引用式链接或脚注，在回复流式输出期间渲染为字面文本；定稿时的全量解析会将其解析。
- **长高亮 fence 会保留完整 token DOM**：流式路径避免重新解析、重新 tokenize 和 reconcile 已完成前缀，但不会丢弃旧颜色或虚拟化 token span。因此最终 DOM 数量仍随 fence 的 token 数增长；嵌套／容器内 fence 与病态的单个超长行仍走通用尾部路径。
- **公式定界符与正文存在歧义**：`$…$` 会把前置与后置符号混用的金额（如 `$5 or 10$.`）排版成公式，并让金额与其后以符号开头的公式的起始 `$` 配对（如 `cost $5, so $(x+1)$`）。`$i$th` 以及紧邻反斜杠的公式（如 `$x$\*`）保持为文本。位于可以开始段落的位置的 `$$` 或 `\[` 会与文档后文（或所在引用块、列表项内）最近的结束定界符配对，因此一个多余的 `$$` 会把直到下一个 `$$` 之间的正文排版成公式。在段落内部，展示公式不能包含空行；除非两个定界符各自独占一行，它的各行还必须带有所在列表项的缩进或引用块的 `>`；在起始定界符前加一个空行即可解除这些限制。不带这种缩进书写的公式之后，下一个未缩进的行会在列表项或引用块之外开始一个段落，以列表或引用标记开头的公式行会结束本次尝试。第一个结束定界符之后还有文本时，只有当公式各行构成一个不含硬换行的段落，公式才是行内公式；此时以 `-` 开头的公式行会开启列表，因此 `$$`、`x`、`- y`、`$$ tail` 是一个段落加一个列表。`\text{…}` 内与外层公式使用相同定界符的公式会让外层公式保持为文本，只排版内层公式；应改用另一对定界符，例如在 `\[…\]` 内使用 `\(…\)`。行内的 `$$…$$`，以及作为标题全部内容的 `$$…$$`，按行内公式检查，因此使用 `\tag` 这类仅限展示公式的命令时保持为文本。`\[…\]` 只作为展示公式：在行内，以及在其后还有文本的行首，它是一对转义的方括号。公式中的 `|` 会拆分表格单元格，因为表格行先被读取；省略行首 `|` 且整行是一个 `$$…$$` 公式的表格行则会被读成展示公式。引用块或列表项内的展示公式如果只在该容器之外才有结束定界符，容器内其余各行上的列表和引用标记显示为文本。
- **公式仅在单个 Markdown 文档内复制为 TeX**：超出其 `MarkdownText` 根节点的选区（例如从用户消息延伸到回复）沿用浏览器原生复制，会将 KaTeX 隐藏的 MathML 文本与可见字形拼接在一起。在单个文档内，非公式内容的纯文本取自 `innerText`，因此与原生复制一样，会包含代码块语言标签和复制按钮文本。
- **Diff 围栏按文件、按侧推断颜色**：`diff` 与 `patch` 围栏解析 hunk 行数预算，使后续文件头仍按文件头处理；每个文件的删除行与新增行分别用其 `---`/`+++` 头写明的语言 tokenize，路径不可识别时正文保持纯文本。流式 diff 每来一个 chunk 都会重新 tokenize；标记列仍保留在复制的源码中。
- **超长行不着色**：所有高亮界面中，长度达到 1,000 个 UTF-16 单元的源码行渲染为一段纯文本，因为 TextMate 扫描成本随行长超线性增长，单个生成行否则会阻塞页面数秒。语法状态会跳过该行，因此在该行开始或结束的注释、模板字符串会使后续行着色错误。高亮仍在渲染期间同步执行，因此数千个普通行的文件仍按比例增加开销。
- **裸 URL 在非 ASCII 标点前结束**：[tokenizer 补丁](../../../patches/micromark-extension-gfm-autolink-literal@2.1.0.patch)和[转换补丁](../../../patches/mdast-util-gfm-autolink-literal@2.0.1.patch)让 GFM 自动链接在非 ASCII 标点、符号或空白处结束，因此路径中含未编码 `（`、`・` 等字符的 URL 只链接到该字符之前；这类 URL 请写成 `<…>` 或 `[…](…)`。URL 后直接跟中日韩文字时仍会并入链接，因为 `/wiki/中文` 这类路径是合法的。两个补丁都绑定精确版本：升级任一依赖时必须重新应用或撤销对应补丁，否则该边界规则会悄然失效。
- **Go 结构体字段规则在本地打了补丁**：Go 语法加载时，重复匹配单行结构体字段的规则会替换为 [worlpaker/go-syntax#25](https://github.com/worlpaker/go-syntax/pull/25) 合入的规则，因为内置规则在 `struct {` 之后含花括号注释等行上会指数级回溯。若依赖升级后该规则消失，加载语法会抛错，Go 代码以纯文本显示；`@shikijs/langs` 发布上游规则后删除此补丁。
- **Perl 匹配规则在本地打了补丁**：Perl 语法加载时，其裸 `/…/` 匹配规则也会在 `,`、`!`、`=`、`=>` 之后以及 `split`、`grep`、`and`、`or`、`not`、`return`、`while` 和 `until` 之后开始，因为内置规则会把 `split /^---\s*$/m, $text` 这类模式当作代码，并将其余源码着色为字符串。这些词以及 `if`/`unless` 仅在前面没有标识符字符、前缀符号（sigil）、`>`、`:` 或 `-` 时才生效，因此 `$split / 2` 和 `$obj->return / 2` 是除法。其他位置的 `/`（例如在 `?`、`[` 或 `print` 之后）仍按除法读取。上游 [textmate/perl.tmbundle](https://github.com/textmate/perl.tmbundle) 语法有同样的规则。若依赖升级改变了该规则，加载语法会抛错，Perl 代码以纯文本显示。
- **鱼形标志是重新绘制的近似版本**：它来自字体字形，而本地设计数据无法导出其矢量几何；在获得精确导出路径前，使用手工重建版本代替。
- **`Pill` 与 `Input` 没有设计来源**：两个原子组件均自行定义；与其相似的侧边栏搜索字段和视图标签条由消费方组合，不是这些原子组件。
- **产品图标依赖 ui-theme 的 sprite**：每个图标只引用自己的 symbol，因此没有 ui-theme 时，或在 iframe 等另一个文档中，图标不渲染任何内容。
- **`StateDot` 没有 `Active` 变体**：支持的状态为 done、warning、ongoing、error 和 idle。
- **面向用户的文案必须由渲染点提供**：这些原子组件是 zero-Cordis 的，拿不到 `ctx.locale`；各功能必须通过原子组件的带类型 prop 提供完整本地化 label。
- **`TerminalBlock` 不是终端模拟器**：它渲染已结束或仍在运行的命令输出，而不是交互式会话：SGR 颜色、回车、退格、行内擦除、制表位与字符宽度会被遵循；绝对光标定位、清屏与备用屏幕序列会被剥离。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
