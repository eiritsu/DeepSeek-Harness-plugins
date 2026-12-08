---
kind: upgrade-guide
description: "macOS 社区电脑操作组合包使用与官方组合包不同的包名。"
---

# 社区电脑操作使用独立包名

[English](guide.md) | 中文

## 变更

macOS 社区组合包使用 `@deepseek-ai/dsh-community-cua-bundle`。Harness `0.2.3-alpha.4` 将旧名 `@deepseek-ai/dsh-cua-bundle` 解析为官方组合包。新包并非对官方组合包的原位更新。

## 迁移

1. 在目标 profile 中停用旧电脑操作组合包。如果是官方内置包，保留安装但不要启用。
2. 单独安装社区包。如果在 `cordis.patch.yml` 中手工挂载，请把条目的 `name` 改为 `@deepseek-ai/dsh-community-cua-bundle`，保留原来的 `id`。
3. 只启用社区组合包。打开其权限面板，确认能看到原生助手及 macOS 辅助功能和屏幕录制的状态。只给面板标识的助手授权。
4. 如果自定义代码调用社区版的远程权限接口，请将 `cuaAccess` 改为 `communityCuaAccess`。官方组合包的调用方无需修改。
