# Agent Note: Desktop 公开开发版更新与主动选择的每日构建

Status: implemented
Archived: 2026-12-13

[English](2026-12-01-desktop-public-develop-and-opt-in-nightly.md) | 中文

## 问题

用户需要在稳定版本与开发版本之间直接选择，而不必同时接受每日构建。把开发版本和每日实验都放在 `nightly` 会使这项选择含糊不清。旧安装也曾把 `nightly` 用作隐式默认值，因此把所有旧 nightly 请求视作主动选择开发版，会使普通用户偏离稳定版本。

## 决策

在通用设置中公开 `stable` 和 `develop`，将 `nightly` 保留给连续点击五次并确认风险后的解锁流程。本决策取代[渠道收敛与解耦发布](2026-11-25-desktop-channel-convergence-and-decoupled-publishing.zh.md)中的双渠道选择、隐藏选择器、否决第三渠道和延期收紧官网安装包限制。旧记录继续负责旧配置迁移、独立发布目标以及仅用于更新清单的请求头。

发布渠道独立于版本后缀：稳定版可以包含选定的 RC 或 alpha 版本，开发版承载开发版本。Nightly 是主动选择每日构建的渠道。投递渠道由发布者选择，版本后缀不会自动决定投递路径。每日构建的调度不属于本次改动。

保留设置版本 `"1"`。无版本的旧 nightly 设置，以及没有有效解锁资格的版本化 nightly 设置均归到 stable。保留既有有效的版本 1 解锁资格。普通渠道选择保留资格但不授予资格；独立解锁动作授予资格并选择 nightly。未保存渠道时，采用[开发版安装包默认渠道](2026-12-04-desktop-develop-package-default.zh.md)规则。

既有 `x-client-channel-source` 值表示解锁资格，而不是所选渠道是否经由手动点击：未解锁安装上报 `default`，手动选择 develop 后也是如此；已解锁安装上报 `explicit`，切回 stable 后也是如此。`x-client-update-channel` 单独携带有效渠道。这样可以保留既有请求头协议，同时区分公开开发版更新与 nightly 资格。

留存安装包的发布目标继续独立于包内渠道。Stable 和 develop 的二进制分别放在各自渠道子目录，nightly 保留既有二进制根目录，避免相同版本号、不同包内渠道的构建相互覆盖。官网发布另外在 CI 发布、放量预检和手动上传入口要求包内渠道为 stable；仅把安装包发布到 stable 清单并不使其获得官网发布资格。

## 考虑过的替代方案

**开发版本与每日构建共用一个 nightly 渠道。** 公开开发版选择也会同时暴露每日实验，而隐藏这个选择又会使普通开发版本难以选择。

**把旧 nightly 请求转向 develop。** 旧官网安装使用 nightly 时并没有主动选择。此类请求保留 stable 回退，而不是静默改变用户原本所属的发布流。

**重置所有解锁记录，或从已安装的包推断同意。** 既有有效的版本 1 资格已经记录了同意。新增 develop 选择不需要新的配置版本，包内渠道标记本身也不能证明用户做出了新的选择。

## 影响

公开选择器将开发版本与 nightly 实验分开，代价是增加一份清单和一个发布选项。Nightly 确认提示不稳定性以及会话或本地数据不兼容风险。切换渠道仍不会降级或立即安装。

设置与发布指南继续作为操作参考：[Desktop 设置](../../../../apps/desktop/README.zh.md#local-desktop-settings)和[升级指南](../../../../docs/upgrade-guide/v0.2.3-alpha.3/desktop-three-channels/guide.zh.md)。既有设置、主进程、provider、发布工具及浏览器测试覆盖渠道与资格组合以及官网限制。

## 后续推进项

生产更新清单准备和网关配置仍由 #9204 跟踪，不包含在本次源码改动中。不满足放行条件的旧 nightly 请求保留 stable 回退；新增 develop 不代表可以改变该回退。每日构建自动化和手动安装 nightly 包后自动选择渠道仍是独立工作。
