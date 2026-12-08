---
kind: upgrade-guide
description: "The community macOS Computer Use bundle uses a separate package name from the official bundle."
---

# Community Computer Use has its own package name

English | [中文](guide.zh.md)

## Change

The community macOS bundle is `@deepseek-ai/dsh-community-cua-bundle`. Harness `0.2.3-alpha.4` resolves the old name, `@deepseek-ai/dsh-cua-bundle`, to its official bundle. The new package is not an in-place update of the official bundle.

## Migration

1. In the target profile, turn off the old Computer Use bundle. If it is built in, leave it installed but disabled.
2. Install the community package separately. In a manual `cordis.patch.yml` row, change `name` to `@deepseek-ai/dsh-community-cua-bundle` and keep the row `id` unchanged.
3. Enable only the community bundle. Open its permission panel and confirm that it reports the native helper and the macOS Accessibility and Screen Recording status. Grant permissions only to the helper the panel identifies.
4. If custom code calls the community permission Remote, change `cuaAccess` to `communityCuaAccess`. Do not change callers of the official bundle.
