# Agent Note: 应用预览使用独立的浮窗层

Status: implemented
Archived: 2026-12-13

[English](2026-11-30-app-cast-floating-layer.md) | 中文

## 问题

[应用投屏](../../../../packages/computer-use/app-cast/README.zh.md)为 Agent 在当前轮次中操作过的每个 CUA 窗口显示一个实时预览。预览需要一个没有标题栏、尺寸跟随源窗口宽高比的面板，需要摆放在其他预览旁边，还需要一个关闭预览的控件。右侧栏的浮动面板由 dock kit 为侧边栏标签绘制，承载的是文档标签：带标题栏的矩形面板，尺寸由用户调整，可以停靠回侧边栏。把预览放进去，需要在 `ui-dockkit` 和 `ui-sidebar-right` 中新增外观、尺寸和摆放的输入。

## 决策

app-cast 在自己的浮窗层中绘制预览，仿照 dock kit 的浮动面板及其[边缘回弹](../feature/2026-10-21-floating-window-edge-recovery.zh.md)实现，不改动 `ui-dockkit` 和 `ui-sidebar-right`。不依赖 React 的 `CastFloats` 类保存每个预览的矩形、宽高比、层叠顺序，以及用户是否移动或缩放过它，并与视口边界一起通过一个 snapshot store 发布。摆放、宽高比更新、移动和缩放都从同一个存储矩形、宽高比和边界推导出绘制矩形，因此预览摆放的位置就是它绘制的位置。

浮窗层注册在已有的 `shell.overlay` 槽位中，并 portal 到文档 body。组件通过 inject 的 `hooks` 区获得 store，通过回调完成置顶、移动、缩放、关闭和挂载帧；组件不读取任何 React context，也不用 effect 同步状态。浮窗层容器使用 z-index 65：预览位于侧边栏浮动面板（60）之上，低于抽屉和 dock kit 菜单（70）、悬浮卡片、对话框、菜单和 toast；主题没有定义层级 token。当前屏幕上的会话来自已有的只读 `ctx.sidebarRight.mounted`。预览不能停靠到侧边栏。

## 考虑过的替代方案

**使用侧边栏浮动标签，外观通过 React context 登记。** 最初的实现为 dock kit 浮窗增加了无标题栏外观和等比尺寸，标签正文通过 context 和 layout effect 登记其外观。业务组件不得读取 context，也不得用 effect 把渲染期可推导的数据推回父级。此外，摆放读取的是存储矩形，绘制使用的却是按宽高比投影后的矩形，因此新面板可能与比 16:9 更高的预览重叠。

**使用侧边栏浮动标签，外观放在标签定义和导航参数中。** 这能消除上述两个缺陷，但要在 `SidebarRightTabDefinition`、dock kit 布局 props 和 `planFloatTab` 中新增字段，并把一套只属于预览的尺寸模型放进两个共享包，而这两个包的浮窗服务于文档标签。

**在主题中新增层级 token。** 目前没有层级刻度。新增层级属于主题包的职责，会为单个使用方修改一个共享包。

## 后果

浮动面板的手势和几何计算存在两份，dock kit 和 app-cast 各自演进；重复代码检查要求 app-cast 的实现保持独立，而不是复制。预览不参与 dock kit 的焦点、层叠和停靠：dock kit 浮窗不会盖住预览，抽屉、菜单和对话框总会盖住预览。宽高比在打开之后才到达的预览，如果按真实尺寸留在原位既完整可见又不与其他预览重叠，就保持原位；否则，未被用户移动或缩放过的预览会重新摆放。

客户端规格测试覆盖按绘制矩形摆放、宽高比更新、拖动阻尼与回弹、四角等比缩放、层叠顺序和帧挂载。相对 Desktop 窗口的层级、macOS 窗口拖动区域以及拖出窗口时的指针捕获需要在 Desktop 中验证。
