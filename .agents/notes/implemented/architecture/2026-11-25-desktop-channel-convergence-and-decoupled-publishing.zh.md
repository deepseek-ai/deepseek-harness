# Agent Note: Desktop 更新渠道向 stable 收敛并与发布目标解耦

Status: implemented

[English](2026-11-25-desktop-channel-convergence-and-decoupled-publishing.md) | 中文

## 问题

早期 Desktop 构建默认内置 `nightly` 更新渠道，写入无版本的 `userData/desktop/settings.json` 时无法区分包内默认值与开发者的主动选择，在通用设置中直接暴露**更新渠道**，并将 CI 发布与放量绑定在构建时写入的单一渠道上。在此机制下，一旦向 `nightly` 投递激进实验包，包内默认或历史无版本偏好指向 `nightly` 的普通存量设备都会收到实验更新；而将同一份已签名版本同时投递到 `stable` 与 `nightly` 又必须重复打包、签名和公证两套产物。

要将普通用户收敛到 `stable` 并保留显式解锁后的 `nightly` 实验能力，需要将构建写入的包内渠道标记、发布目标渠道、客户端解锁状态，以及供更新网关区分未解锁旧请求与显式解锁请求的清单请求头拆分开来。

## 决策

[Desktop 设置规则](../../../../apps/desktop/README.zh.md#local-desktop-settings)区分公开渠道 `stable`、`develop` 与需要主动启用的 `nightly`。旧文件无法证明用户主动选择过每日构建。迁移必须保留明确的选择，不能从安装包标记或版本后缀推断用户意愿。

[打包流程](../../../../apps/desktop/packaging/README.zh.md)将 `DSH_DESKTOP_UPDATE_CHANNEL` 默认为 `stable`。发布方独立于签名安装包的标记选择更新源。回滚使用 `DESKTOP_PUBLISH_ROUTE.channel` 而非 `manifest.source.channel`，确保恢复实际收到该版本的发布路径。

启动时给新设置写入 `"version": "1"` 并原地迁移有效的无版本设置。迁移移除无版本的 `updates.channelUnlocked`，将无版本的 `nightly` 选择重置为 `stable`。格式错误或不受支持的文档保持原样。版本 `"1"` 与 `updates.channelUnlocked: true` 同时存在才允许选择 `nightly`。选择公开渠道既不会授予也不会撤销该资格。

`DesktopUpdateProvider` 继承 `electron-updater` 的 `GenericProvider`，仅在 `.yml` 更新清单请求上附带非机密来源请求头（`x-dsh-config-version`、`x-client-update-channel`、`x-client-channel-source`、`x-client-version`、`x-client-bundled-dsh-version`、`x-client-platform`、`x-client-arch`，以及复用 `<userData>/.updaterId` 的 `x-client-device-id`），而 `.zip`、`.exe` 与 `.blockmap` 二进制下载不携带这些请求头。

## 渠道术语与清单路由

安装包标记、发布目标、生效渠道与更新源 URL 各有用途。未保存渠道时，`develop` 包默认使用 `develop`，其他包默认使用 `stable`。稳定渠道可以发布 RC 或 alpha 版本。自动降级保持禁用。外部网关根据以下来源请求头处理旧版每日构建请求。

| 公开更新查询入口 | 请求条件 | 返回内容 |
|---|---|---|
| `stable[-mac].yml` | 任意请求 | 当前 `stable` 渠道源元数据 |
| `nightly[-mac].yml` | 缺少 `x-dsh-config-version: 1` 或缺少 `x-client-channel-source: explicit` | 当前 `stable` 渠道源元数据 |
| `nightly[-mac].yml` | 同时携带 `x-dsh-config-version: 1` 与 `x-client-channel-source: explicit` | 当前 `nightly` 渠道源元数据 |

未满足解锁条件的 `nightly[-mac].yml` 请求直接返回同平台持续更新的当前 `stable` 源元数据，不另行维护冻结的第三份基线 YAML；`stable` 的发布、灰度放量与回滚会同步作用于 `stable[-mac].yml` 与未解锁的 `nightly[-mac].yml` 请求，网关与 CDN 缓存须隔离锁定与已解锁两类响应。

## 分发约束

- **外部更新网关分流配置（#9204）**：在停止向 `nightly` 同步投递稳妥版本前，由网关或动态更新服务对 `/dsh-desk/feeds/<target>/<feed>.yml` 按上表规则启用请求头分流；客户端启动、迁移与渠道切换不依赖网关切换时机。
- **官网分发。** 官网安装包必须标记为 `stable`，与哪些更新源发布该安装包无关。
- **登录账号维度灰度请求头（#9204）**：向清单请求补充已登录账号标识请求头的工作留待动态更新分发后端消费该字段时一并接入。

## 考虑过的替代方案

**为每种版本后缀设立独立渠道。** 这会增加更新源和签名选项，却无法区分旧版默认值与用户授权。版本标签不能决定更新受众。

**给升级和全新安装使用不同的设置版本。** 移除有歧义的每日构建默认值后，两者采用相同的资格检查。额外的 schema 版本会引入没有行为差异的分支。

**按目标渠道分别构建签名安装包。** 仅为改写 `dshDesktopUpdateChannel` 而对同一源码提交重复执行构建、macOS 公证与 Windows EV 签名会使构建成本翻倍，也无法直接将已验收产物晋升投递到另一渠道；解耦发布目标渠道与包内标记可消除重复构建。

**向所有 updater HTTP 请求附加来源请求头。** 若将自定义请求头写入全局 `updater.requestHeaders`，COS/CDN 上的 `.zip`、`.exe` 与 `.blockmap` 分片下载也会携带这些头，可能破坏二进制缓存命中或触发跨域头拒绝；在 `DesktopUpdateProvider.httpRequest` 内仅对 `.yml` 请求加头可保持二进制分发不变。

**无可用更新时返回 HTTP `204 No Content`。** `electron-updater` 6.8.9 的 `GenericProvider` 会无条件解析 `.yml` 响应体，将空的 `204` 响应视为无效更新元数据报错；无更新时仍应返回版本号小于或等于客户端当前版本的合法 YAML。

## 结果

- 用户可在 `stable` 和 `develop` 之间切换，无需接受每日构建。解锁 `nightly` 必须另行确认风险提示。
- 存量设备随当前渠道出现更高版本后分批升级并迁移至 `"version": "1"`，无需启用自动降级；`DesktopSettingsFile.initialize()` 长期保留无版本迁移逻辑以覆盖跳过中间过渡版本的设备。
- 更新源的发布和回滚遵循所选发布路径。官网下载仍需单独检查安装包标记。
- 每次 `.yml` 检查均携带显式版本化来源标识（解锁后为 `x-dsh-config-version: 1` 与 `x-client-channel-source: explicit`），使外部网关可在不影响二进制下载缓存的前提下将 `nightly` 实验包与未解锁的 `nightly[-mac].yml` 请求隔离。
- `userData/desktop/settings.json` 遇到不支持的 `version` 值时显式报错暂停更新，绝不静默覆盖更高版本或已损坏的配置文件。
