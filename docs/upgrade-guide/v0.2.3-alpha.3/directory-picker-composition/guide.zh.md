---
kind: upgrade-guide
description: "自适应目录选择器只挂载 Host 后端；两个浏览器 surface 都是常驻注册的 Component Factory，GUI 组合不再通过组合包行来固定交互方式。"
---

# 目录选择器 surface 改为常驻注册的 Factory

[English](guide.md) | 中文

## 变更

以前，`directory-picker` 行（`@deepseek-ai/dsh-host-directory-picker-auto`）在启动时解析交互方式，并把它的 Host 后端与浏览器 surface 都作为 Loader 条目挂载。固定交互方式意味着禁用该行，再插入一个具体后端行和一个 `ui-directory-picker-*` 客户端行。每个客户端 surface 自行占用 `ui-workspace` 的三个 directory-flow slot。

现在 `@deepseek-ai/dsh-client-ui-directory-picker-browse` 与 `@deepseek-ai/dsh-client-ui-directory-picker-native` 是 web-app bundle 里常驻的行，只注册 Component Factory `directory.browser.web` 与 `directory.browser.native`，不再占用任何 slot。`directory-picker` 行只做自适应。它的 Host 面每次激活对 Host 事实采样一次，只挂载解析出的后端，并通过页面全局量 `__DSH_DIRECTORY_PICKER_BACKEND__` 把选择随每个渲染页面发布；它的浏览器半部用匹配的 Factory 占用目录流程。交互方式没有 `Config` 字段或其他运行期覆盖入口，也不新增任何 Remote 调用或其他目录选择请求。访问行为保持不变：browse 对所有 Peer 占用流程，native 只在当前 Peer 可以调用 `directoryPicker/pick` 时占用。

受影响的是：为 GUI 组合固定过交互方式、或依赖预置客户端 surface 行来填充工作区目录流程的自定义 `cordis.yml`、bundle patch 与 `--patch` overlay。使用随包发布的 `@deepseek-ai/dsh-web-app` bundle 且未覆盖目录选择器的组合无需改动。直接组合后端行以获取 `ctx.directoryPicker` 的 Host-only 组合仍然可用。

该包的安装闭包也随之变化：它不再把 `@deepseek-ai/dsh-host-directory-picker-browse`、`@deepseek-ai/dsh-host-directory-picker-native`、`@deepseek-ai/cordis-plugin-loader` 或 `@deepseek-ai/dsh-client-connection` 声明为 `peerDependencies`。直接消费发布包、原先依靠 peer 自动安装带入后端的部署，需要自行声明 `@deepseek-ai/dsh-host-directory-picker-browse` 或 `@deepseek-ai/dsh-host-directory-picker-native`；仓库内的 `@deepseek-ai/dsh-web-app` bundle 已声明两者。

## 迁移

1. 在每个固定过 GUI 交互方式的 overlay 或 profile patch 中，把整套机制删掉：`directory-picker` 的 `disabled: true` 条目、插入的具体后端行，以及插入的 `ui-directory-picker-*` 行。在生效的自适应行旁边保留具体后端行会立刻报错，提示 `directoryPicker` 服务重复。

   ```yaml
   # remove
   - id: directory-picker
     disabled: true
   - insert:
       - id: directory-picker-browse
         name: '@deepseek-ai/dsh-host-directory-picker-browse'
       - id: ui-directory-picker-browse
         name: '@deepseek-ai/dsh-client-ui-directory-picker-browse'
   ```

   随后由预置行依据 Host 事实选择交互方式。必须使用应用内对话框的部署需要让 Host 事实解析为 `browse`：在 `connection.trustedHosts` 中信任一个非回环 authority、绑定非回环地址、通过 SSH 启动，或运行在没有可用显示器或 chooser 二进制的 Linux Host 上。桌面 Host 上有人值守的回环启动解析为 `native`。如果自适应行生效时无法满足这些事实，就保持自适应行禁用，只组合一个具体后端行供 Host-only 使用 `ctx.directoryPicker`；这种组合不带来浏览器 surface。

2. 从自定义浏览器名册中移除 `ui-directory-picker-browse` / `ui-directory-picker-native` 行；web-app bundle 已经包含它们。仅为暴露 `ctx.directoryPicker` 而插入具体后端行的 Host-only 组合，去掉旁边的客户端 surface 行。

3. 向 `directory-flow` slot 贡献自有占用组件的第三方不受影响。从 `@deepseek-ai/dsh-host-directory-picker-auto` 导入 `SURFACE_PACKAGES` 的代码只需改用 `BACKEND_PACKAGES`；surface 已是普通静态行。

4. 确认方式：启动 Web GUI。解析为 `browse` 的 Host 从每个添加工作区入口打开应用内「选择工作区目录」对话框；解析为 `native` 的 Host 打开操作系统选择器。被编辑的配置文件通过 `pnpm run verify-cordis-config`。
