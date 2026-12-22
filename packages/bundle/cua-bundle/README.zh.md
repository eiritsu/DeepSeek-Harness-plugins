---
description: "使用独立的社区电脑操作组合包及其 macOS 权限面板。"
kind: "package-bundle"
---

# @deepseek-ai/dsh-community-cua-bundle

[English](README.md) | 中文

## 摘要

macOS 社区组合包为 PTC 预设添加 `cua` 工具，并提供权限面板。它使用独立于官方组合包的包名。

## 目录

- [使用此包](#use-this-package)
- [了解实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## 使用此包

在同一 profile 启用 `@deepseek-ai/dsh-community-cua-bundle` 前，请停用官方 `@deepseek-ai/dsh-cua-bundle`（在 `0.3.0-rc.4+` 上也可在设置中关闭内置 `@deepseek-ai/dsh-cua`），或停用使用旧名安装的社区包。两个提供方不能同时运行。

[预览版安装包](https://github.com/eiritsu/DeepSeek-Harness-plugins/releases/download/v0.3.0-rc.4.20261222.1/deepseek-ai-dsh-community-cua-bundle-0.3.0-rc.4.tgz)支持 DeepSeek Harness `>=0.2.0-rc.2 <=0.3.0-rc.4`，包含使用临时签名的 macOS 原生助手（仅支持 Apple 芯片 arm64），并在 Plugins 详情页内置检查更新与自动卸载重装功能。助手未经 Apple 公证，macOS 可能阻止运行。请勿为此预览版关闭 Gatekeeper。包名变更见[迁移指南](../../../docs/upgrade-guide/v0.2.2-rc.1/community-computer-use-package/guide.zh.md)。

-----

<a id="understand-the-implementation"></a>
## 了解实现

<details>
<summary>Profile 组装和权限</summary>

[Profile 补丁](cordis.patch.yml)在 macOS 上挂载[原生提供方](src/index.ts)，将 PTC 设为默认预设，并配置 PTC 的内存状态。[权限面板](src/client/index.ts)分别显示 macOS 权限和提供方保存的逐应用授权决定。

</details>

-----

<a id="model-experience"></a>
## 模型体验

### 电脑操作

#### 模型看到的内容

PTC 预设提供 `cua` 和[提供方操作说明](src/guidance.ts)。仅当模型路由支持图像输入时，截图才会进入模型请求。

#### Token 影响

工具签名和说明会增加系统前缀的长度；使用工具时，观察结果和图像会加入请求历史。

#### KV Cache 影响

预设和配置相同的请求可复用稳定的工具签名和说明所形成的缓存前缀；更改预设或提供方说明会改变此前缀。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

社区组合包仅支持 macOS。macOS 辅助功能和屏幕录制权限独立于逐应用授权，组合包不会授予这些系统权限。电脑操作注册表一次只允许一个提供方。

此组合包不发布 invariant 配套模块。提供方注册表负责独占注册，平台权限状态由 macOS 管理。
