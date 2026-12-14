# Agent Note: 开发版安装包的默认更新渠道

Status: implemented
Archived: 2026-12-13

[English](2026-12-04-desktop-develop-package-default.md) | 中文

## 问题

通过直链安装 develop 包的内测用户需要从开发版更新源取得后续版本（#9204）。

## 决策

未保存渠道时，Desktop 对 develop 包使用 develop，对其他包使用 stable。这取代了[公开开发版与每日构建解锁](2026-12-01-desktop-public-develop-and-opt-in-nightly.zh.md)中的统一默认渠道。已保存的公开渠道优先，nightly 仍需有效解锁资格。

## 考虑过的替代方案

**所有包默认使用 stable。** 通过直链安装 develop 包的用户必须先手动切换渠道才能收到下一次开发版更新。

## 影响

安装和升级使用同一规则，更换安装包可能改变未保存渠道的用户下一次检查的更新源。选择并保存公开渠道可使后续检查继续使用该渠道。
