# Agent Note: 默认用 TypeScript 7 编译，只有明确要求时才用 TypeScript 6

Status: implemented

[English](2026-12-24-typescript-7-by-default.md) | 中文

## 问题

[编译器选择](2026-11-28-typescript-7-native-compiler.zh.md)保留 TypeScript 6 作为默认值，因为两个原生编译器当时都是预发布版本。`typescript@7.1.2` 与复现它的 tsrs 7.1.0 都是正式版。

## 决定

不加配置时，CI 机器（`CI=true`）用官方 TypeScript 7 编译器，其他机器用 tsrs。两者的产物相同。

`DSH_LEGACY_TYPESCRIPT_COMPILER=1` 在任何机器上都选择 TypeScript 6，它取代了实验开关。每个工作流都传递同名的仓库变量，所以设置它不用提交就能让整个 CI 回到 TypeScript 6。PR 的第二次类型检查从实现表中取另一个 TypeScript 大版本，因此使用 TypeScript 6。

使用官方编译器时，Host aggregate 检查需要的内存超过标准 GitHub 托管 runner 的内存。需要这项检查的 job 用更大的 runner；只需要构建产物的 job 只构建产物。

## 考虑过的替代方案

**在 CI 中打开实验开关，默认值不变。** 不采用。在每个开发者都打开开关之前，本机与 CI 的构建会使用不同的 TypeScript 大版本。

**用 `GOGC` 或 `GOMEMLIMIT` 限制编译器的内存。** 不采用。两者都以时间为代价，并且随着仓库变大要重新调整。

## 影响

发布的 `lib/types` 文件的文本会变，诊断和文件名不变。没有 `CI=true` 的机器用 tsrs 编译。在不投递文件事件的挂载上，`dev:web` 需要 legacy 开关才能持续更新 `lib/types`。
