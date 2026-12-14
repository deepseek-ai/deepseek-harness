---
kind: upgrade-guide
description: "模型目录未指定请求图片的宽度或高度上限时，pi-ai 现在将缺失的上限设为 2000 像素。"
---

# pi-ai 请求图片的默认尺寸上限

[English](guide.md) | 中文

## 变更

如果 pi-ai 提供商没有配置 `requestImageMaxDimension`，模型目录中缺失的宽度或高度上限现在默认为 2000 像素。此前适配器对缺失的那一项不设上限。发给自定义提供商的长截图分辨率可能因此降低，已保存的附件保持不变。

## 迁移

1. 如果 2000 像素已够用，保留默认设置即可。需要更高上限时，在 `$DSH_HOME/profiles/<profile>/cordis.patch.yml` 中为该提供商设置 `requestImageMaxDimension`，选择端点对宽度和高度都接受的值。
2. 发送一张长截图，在网关查看请求中的图片尺寸。总像素和字节数限制可能让图片进一步缩小。
