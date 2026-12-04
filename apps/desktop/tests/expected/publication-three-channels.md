
## 发布前确认

核对以下信息后，点击 **Review deployments**，选择 <code>desktop-production</code> 并点击 **Approve and deploy**；信息有误请点击 **Reject**。

| 项目 | 发布信息 |
| --- | --- |
| 发布环境 | <code>production</code> |
| 版本号 | <code>1.0.0</code> |
| 包内渠道标记 | <code>stable</code> |
| 发布目标渠道 | <code>stable</code>、<code>develop</code>、<code>nightly</code> |
| 更新灰度比例（stable） | 20% |
| 更新灰度比例（develop） | 20% |
| 更新灰度比例（nightly） | 20% |
| 平台 | <code>mac-arm64</code> |
| 下载地址预览 | <a href="https&#58;//download.deepseek.com/dsh-desk/bin/mac-arm64/stable/deepseek-harness-1.0.0-mac-arm64.dmg">https&#58;//download.deepseek.com/dsh-desk/bin/mac-arm64/stable/deepseek-harness-1.0.0-mac-arm64.dmg</a><br><a href="https&#58;//download.deepseek.com/dsh-desk/bin/mac-arm64/develop/deepseek-harness-1.0.0-mac-arm64.dmg">https&#58;//download.deepseek.com/dsh-desk/bin/mac-arm64/develop/deepseek-harness-1.0.0-mac-arm64.dmg</a><br><a href="https&#58;//download.deepseek.com/dsh-desk/bin/mac-arm64/deepseek-harness-1.0.0-mac-arm64.dmg">https&#58;//download.deepseek.com/dsh-desk/bin/mac-arm64/deepseek-harness-1.0.0-mac-arm64.dmg</a><br>发布后的目标地址，审批前不保证可下载。 |
| 升级 YAML | <a href="https&#58;//download.deepseek.com/dsh-desk/feeds/mac-arm64/stable-mac.yml">https&#58;//download.deepseek.com/dsh-desk/feeds/mac-arm64/stable-mac.yml</a><br><a href="https&#58;//download.deepseek.com/dsh-desk/feeds/mac-arm64/develop-mac.yml">https&#58;//download.deepseek.com/dsh-desk/feeds/mac-arm64/develop-mac.yml</a><br><a href="https&#58;//download.deepseek.com/dsh-desk/feeds/mac-arm64/nightly-mac.yml">https&#58;//download.deepseek.com/dsh-desk/feeds/mac-arm64/nightly-mac.yml</a><br>本次发布将更新此文件；审批前可能不存在或仍指向旧版本。 |
| 打包来源 | <a href="https&#58;//github.com/owner/repo/actions/runs/11/attempts/1">查看打包运行 #11 · 第 1 次尝试</a><br>源码：<code>master @ bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb</code><br>打包机器：<code>fixture-runner</code> |
| 签名与公证 | DMG 校验通过<br>ZIP 内应用校验通过 |
| 官网固定安装包 | <a href="https&#58;//download.deepseek.com/desktop/dsh-latest-macos-arm64.dmg">https&#58;//download.deepseek.com/desktop/dsh-latest-macos-arm64.dmg</a><br>替换为版本 <code>1.0.0</code>；已有安装包会被替换，无防降级保护；官网上传与刷新在后续 job 中执行，可能需另行审批。 |
| Git tag | <code>desktop-v1.0.0</code> |

### 批准后将执行

1. 重新校验产物与发布目标；若与审批摘要不一致则停止。
2. 逐个所选渠道独立加锁，上传缺少的文件并跳过内容一致的已有文件；发现内容冲突则停止。
3. 更新上述升级 YAML，并按单渠道保存独立发布记录。
4. 为实际打包提交创建上述 Git tag；若 tag 创建失败，记录“已发布，待补 tag”。

<details>
<summary>技术详情与文件清单</summary>

COS 存储桶：<code>prod-1250000000</code>

审批摘要 SHA-256：<code>cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc</code>

共 12 个文件；大小及 SHA-256 对应实际上传字节，包括更新后的 YAML 内容。

| 文件 | 大小 | SHA-256 |
| --- | --- | --- |
| <a href="https&#58;//download.deepseek.com/dsh-desk/bin/mac-arm64/stable/deepseek-harness-1.0.0-mac-arm64.dmg">deepseek-harness-1.0.0-mac-arm64.dmg</a> | 11 字节 | <code>eac5da462cb16554774d722fa4093739ffc9ade2f4c6e8ee54041e71908f1408</code> |
| <a href="https&#58;//download.deepseek.com/dsh-desk/bin/mac-arm64/stable/deepseek-harness-1.0.0-mac-arm64.zip">deepseek-harness-1.0.0-mac-arm64.zip</a> | 17 字节 | <code>2a0b19afdfe6ba2d01a822bf194bf3a6e59fb0cf1dd907141a6f081a735bfd88</code> |
| <a href="https&#58;//download.deepseek.com/dsh-desk/bin/mac-arm64/stable/deepseek-harness-1.0.0-mac-arm64.zip.blockmap">deepseek-harness-1.0.0-mac-arm64.zip.blockmap</a> | 16 字节 | <code>4fd6c7d73e713d7f54f173dfc845d046d267f9e62c80a92670b0696131bfb74a</code> |
| <a href="https&#58;//download.deepseek.com/dsh-desk/feeds/mac-arm64/stable-mac.yml">stable-mac.yml</a> | 282 字节 | <code>bb448c67a6e5c9840045500f0a551bf6394497c7e924c31f0debb789e8b5dcd2</code> |
| <a href="https&#58;//download.deepseek.com/dsh-desk/bin/mac-arm64/develop/deepseek-harness-1.0.0-mac-arm64.dmg">deepseek-harness-1.0.0-mac-arm64.dmg</a> | 11 字节 | <code>eac5da462cb16554774d722fa4093739ffc9ade2f4c6e8ee54041e71908f1408</code> |
| <a href="https&#58;//download.deepseek.com/dsh-desk/bin/mac-arm64/develop/deepseek-harness-1.0.0-mac-arm64.zip">deepseek-harness-1.0.0-mac-arm64.zip</a> | 17 字节 | <code>2a0b19afdfe6ba2d01a822bf194bf3a6e59fb0cf1dd907141a6f081a735bfd88</code> |
| <a href="https&#58;//download.deepseek.com/dsh-desk/bin/mac-arm64/develop/deepseek-harness-1.0.0-mac-arm64.zip.blockmap">deepseek-harness-1.0.0-mac-arm64.zip.blockmap</a> | 16 字节 | <code>4fd6c7d73e713d7f54f173dfc845d046d267f9e62c80a92670b0696131bfb74a</code> |
| <a href="https&#58;//download.deepseek.com/dsh-desk/feeds/mac-arm64/develop-mac.yml">develop-mac.yml</a> | 283 字节 | <code>29314cc9813a543395bee880970432059e71e35e5a4d4ff1eb3f558063d6a378</code> |
| <a href="https&#58;//download.deepseek.com/dsh-desk/bin/mac-arm64/deepseek-harness-1.0.0-mac-arm64.dmg">deepseek-harness-1.0.0-mac-arm64.dmg</a> | 11 字节 | <code>eac5da462cb16554774d722fa4093739ffc9ade2f4c6e8ee54041e71908f1408</code> |
| <a href="https&#58;//download.deepseek.com/dsh-desk/bin/mac-arm64/deepseek-harness-1.0.0-mac-arm64.zip">deepseek-harness-1.0.0-mac-arm64.zip</a> | 17 字节 | <code>2a0b19afdfe6ba2d01a822bf194bf3a6e59fb0cf1dd907141a6f081a735bfd88</code> |
| <a href="https&#58;//download.deepseek.com/dsh-desk/bin/mac-arm64/deepseek-harness-1.0.0-mac-arm64.zip.blockmap">deepseek-harness-1.0.0-mac-arm64.zip.blockmap</a> | 16 字节 | <code>4fd6c7d73e713d7f54f173dfc845d046d267f9e62c80a92670b0696131bfb74a</code> |
| <a href="https&#58;//download.deepseek.com/dsh-desk/feeds/mac-arm64/nightly-mac.yml">nightly-mac.yml</a> | 275 字节 | <code>f4128d0bac098b054851a4e75df7a790243aaa45005f2c1fc32306750a7e2ed1</code> |

</details>

若仓库为公开仓库，此摘要中的下载路径及 test 发布的 release ID 也会公开。随机前缀不能替代访问鉴权。
