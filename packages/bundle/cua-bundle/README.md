---
description: "Use the independent community Computer Use bundle and its macOS permission panel."
kind: "package-bundle"
---

# @deepseek-ai/dsh-community-cua-bundle

English | [中文](README.zh.md)

## Summary

The community macOS bundle adds the `cua` tool to the PTC preset and provides a permission panel. Its package name is distinct from the official bundle.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## Use this package

Disable the official `@deepseek-ai/dsh-cua-bundle` (or turn off built-in `@deepseek-ai/dsh-cua` in Settings on `0.3.0-rc.4+`), or remove a previously installed community copy using the old name, before enabling `@deepseek-ai/dsh-community-cua-bundle` in the same profile. The providers cannot run together.

The [preview install package](https://github.com/eiritsu/DeepSeek-Harness-plugins/releases/download/v0.3.0-rc.4.20261222.1/deepseek-ai-dsh-community-cua-bundle-0.3.0-rc.4.tgz) supports DeepSeek Harness `>=0.2.0-rc.2 <=0.3.0-rc.4`, includes an ad hoc-signed native helper for macOS Apple silicon (arm64), and adds built-in release update support on its Plugins detail page. Apple has not notarized it, and macOS may block the helper. Do not disable Gatekeeper to use this preview. See the [migration guide](../../../docs/upgrade-guide/v0.2.2-rc.1/community-computer-use-package/guide.md) for the package-name change.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Profile composition and permissions</summary>

The [profile patch](cordis.patch.yml) mounts the [native provider](src/index.ts) on macOS, selects PTC as the default preset, and configures in-memory PTC state. The [permission controls](src/client/index.ts) report macOS privileges separately from the provider’s saved per-application decisions.

</details>

-----

<a id="model-experience"></a>
## Model Experience

### Computer Use

#### What the model sees

The PTC preset exposes `cua` and the [provider instructions](src/guidance.ts). A screenshot enters a model request only when its model route supports images.

#### Token effect

The tool signature and instructions add to the system prefix; tool observations and images add to request history as they are used.

#### KV Cache effect

The stable signature and instructions can share a cached prefix across requests with the same preset and configuration; changing the preset or provider instructions changes that prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

The community bundle runs only on macOS. macOS Accessibility and Screen Recording privileges are separate from per-application approval; the bundle does not grant them. The provider registry admits one Computer Use provider at a time.

This bundle does not publish an invariant companion. The provider registry owns exclusive registration, and macOS owns the platform permission state.
