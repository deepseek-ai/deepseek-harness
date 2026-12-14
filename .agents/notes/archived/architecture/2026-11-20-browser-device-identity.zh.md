# Agent Note: 设备身份随浏览器配置保留

Status: implemented
Archived: 2026-12-13

[English](2026-11-20-browser-device-identity.md) | 中文

## Problem

Host 失去运行时 Peer 后，浏览器仍可携带 Cookie 重连。不同浏览器可以拥有相同的 owner 权限，设备目录需要一个在重连后仍可识别浏览器的标识。

## Decision

认证插件持有它接纳的 Peer。Device Hub 独立跟踪在线状态，部署者选择一个识别来源来确认哪些登录属于同一设备。稳定标识限定在来源内，两套资产系统可以独立使用相同的资产编号。默认来源通过浏览器在当前站点的 IndexedDB 事务中读取或创建的私有标识识别浏览器配置。Peer 可以先上线，随后通过已认证的连接上报证据。Hub 重载后，签发方可以重新登记活跃的 Peer。

## Alternatives considered

**由客户端指定公开 ID。** 能读取设备列表的客户端也能看到其他设备的 ID。用浏览器私有的随机值计算公开 ID，使浏览器可以找回原记录，仅持有列表中 ID 的客户端无法据此认领该记录。

**远程登录强制 HTTPS。** 局域网继续支持 HTTP。设备目录记录 Host 监听器是否观测到 TLS。上游终止 TLS 后可通过 HTTP 向 Host 转发连接。

## Consequences

只要保留站点存储，续签登录 Cookie 或退出后重新登录均可沿用浏览器配置。不同浏览器配置彼此独立。通过 HTTP 连接时，登录 Cookie 和浏览器配置值在传输中可见。
