# DeepSeek Harness Plugins

English | [中文](README.zh.md)

This repository distributes optional DeepSeek Harness plugins maintained by Eiritsu. Release `v0.3.0-rc.4.20261222.1` upgrades `@deepseek-ai/dsh-calendar`, `@deepseek-ai/dsh-memory`, `@deepseek-ai/dsh-tools-connections`, `@deepseek-ai/dsh-community-cua-bundle`, and `@deepseek-ai/dsh-purge` for **0.3.0-rc.4** (with backwards compatibility and built-in check-and-reinstall updates in Plugins); the remaining four add-ons are distributed for **0.2.2-rc.1**, **0.2.2-alpha.2**, **0.2.1-rc.5**, **0.2.1-rc.3**, **0.2.1-alpha.1**, and **0.2.1-alpha.2** (`>=0.2.0-rc.2 <0.3.0`). Install only packages that match the supported Harness releases.

## Install a plugin

Every published bundle below has a Release install URL in the last column. Copy that URL and paste it into **Plugins → Install** in the Web or Desktop app, which installs it as given. The Source column is for reading code: a GitHub directory URL is neither a git repository nor a tarball, so the installer rejects it.

Quit and reopen the app after updating an installed bundle: an open app keeps serving what it loaded before the update. Desktop installs and updates bundles from its own Plugins page, and the CLI form below applies only to profiles the CLI manages:

```sh
dsh plugin --profile <profile> add /absolute/path/to/<asset-file>
```

`dsh plugin` forwards package operations to the profile's pnpm. If adding a Release URL fails with `ERR_PNPM_MISSING_TARBALL_INTEGRITY`, pnpm has encountered a tarball lockfile entry without integrity; install the downloaded local file instead.

After installation, enable the bundle in **Plugins**. UI bundles use the shared Web Client, so they run in both the matching Web app and Desktop app unless the table marks a narrower scope. Headless profiles can use Host-only bundles but cannot display Client UI.

For development from a full source checkout, build the checkout first, then link the package directory into a CLI-managed profile:

```sh
pnpm install
pnpm run build
dsh plugin --profile <profile> add /absolute/path/to/DeepSeek-Harness-plugins/<source-package-path>
```

A local directory install links the checkout; keep that checkout available while the profile uses it. Packaged Desktop users should install a Release asset through the Desktop Plugins page.

## Run

Use the full source checkout to launch the Web application. The [Web UI guide](docs/user/guide/index.md) covers normal use.

### Run from source

```sh
git clone https://github.com/eiritsu/DeepSeek-Harness-plugins.git
cd DeepSeek-Harness-plugins
pnpm install
pnpm run build
pnpm dsh web
```

## Installable bundles

Each row gives the source directory for reading the code and the exact install URL to copy. These nine are the plugins this repository maintains and publishes on their own. Calendar (`>=0.2.2-rc.1 <=0.3.0-rc.4`), Tools and connections (`>=0.2.0-rc.2 <=0.3.0-rc.4`), macOS Computer Use (`@deepseek-ai/dsh-community-cua-bundle`, `>=0.2.0-rc.2 <=0.3.0-rc.4`), Memory (`@deepseek-ai/dsh-memory`, `>=0.2.0-rc.2 <=0.3.0-rc.4`), and Purge & Red-Team (`@deepseek-ai/dsh-purge`, `>=0.2.0-rc.2 <=0.3.0-rc.4`) are published at version `0.3.0-rc.4` and include built-in release update support in Plugins; the remaining four bundles stay at `0.2.2-rc.1` (`0.2.1-alpha.1` through `0.2.2-rc.1`). Historical experimental packages are not listed as current standalone install items.

| Add-on | Package | Feature and surface | Source (browsing only) | Install URL |
|---|---|---|---|---|
| Superagent | `@deepseek-ai/dsh-superagent` | DeepSeek official proactive coding agent prototype with GitHub/Feishu listeners, policy evaluation, task session dispatch, and built-in UI management panel; Web and Desktop | <https://github.com/eiritsu/DeepSeek-Harness-plugins/tree/main/packages/bundle/superagent> | <https://github.com/eiritsu/DeepSeek-Harness-plugins/releases/download/v0.2.2-rc.1.20261110.1/deepseek-ai-dsh-superagent-0.2.2-rc.1.tgz> |
| Calendar | `@deepseek-ai/dsh-calendar` | Calendar view over Schedule automations, local entries, and user-supplied iCalendar subscriptions with built-in release updater (`0.2.2-rc.1`–`0.3.0-rc.4`); Web and Desktop | <https://github.com/eiritsu/DeepSeek-Harness-plugins/tree/main/packages/bundle/calendar> | <https://github.com/eiritsu/DeepSeek-Harness-plugins/releases/download/v0.3.0-rc.4.20261222.1/deepseek-ai-dsh-calendar-0.3.0-rc.4.tgz> |
| Memory | `@deepseek-ai/dsh-memory` | Local, workspace-aware long-term memory derived from Hy-Memory with automatic turn capture, model distillation and reconciliation, pre-step recall, memory tools, Settings page with model selection, and built-in release updater (`0.2.0-rc.2`–`0.3.0-rc.4`); Host and Web | <https://github.com/eiritsu/DeepSeek-Harness-plugins/tree/main/packages/bundle/memory> | <https://github.com/eiritsu/DeepSeek-Harness-plugins/releases/download/v0.3.0-rc.4.20261222.1/deepseek-ai-dsh-memory-0.3.0-rc.4.tgz> |
| Community plugin catalog | `@deepseek-ai/dsh-community-plugin-catalog` | Browse and install community plugin packages; Web and Desktop | <https://github.com/eiritsu/DeepSeek-Harness-plugins/tree/main/packages/bundle/community-plugin-catalog> | <https://github.com/eiritsu/DeepSeek-Harness-plugins/releases/download/v0.2.2-rc.1.20261110.1/deepseek-ai-dsh-community-plugin-catalog-0.2.2-rc.1.tgz> |
| Community skill catalog | `@deepseek-ai/dsh-community-skill-catalog` | Dual-source skill discovery (`sickn33/agentic-awesome-skills` GitHub index and `skills.sh`), `SKILL.md` preview, and pinned-commit installation; Web and Desktop | <https://github.com/eiritsu/DeepSeek-Harness-plugins/tree/main/packages/bundle/community-skill-catalog> | <https://github.com/eiritsu/DeepSeek-Harness-plugins/releases/download/v0.2.2-rc.1.20261110.1/deepseek-ai-dsh-community-skill-catalog-0.2.2-rc.1.tgz> |
| IM Integration | `@deepseek-ai/dsh-im-integration` | Multi-platform IM gateway (Lark/Feishu, DingTalk, WeCom, WeChat, QQ, Telegram, Discord) with per-platform config, whitelist access control, and full-autonomy / moderation toggle; Web and Desktop | <https://github.com/eiritsu/DeepSeek-Harness-plugins/tree/main/packages/bundle/im-integration> | <https://github.com/eiritsu/DeepSeek-Harness-plugins/releases/download/v0.2.2-rc.1.20261110.1/deepseek-ai-dsh-im-integration-0.2.2-rc.1.tgz> |
| Tools and connections | `@deepseek-ai/dsh-tools-connections` | Add Brave and Tavily search providers, Firecrawl extraction, settings, and built-in release updater (`0.2.0-rc.2`–`0.3.0-rc.4`); Web and Desktop | <https://github.com/eiritsu/DeepSeek-Harness-plugins/tree/main/packages/bundle/tools-connections> | <https://github.com/eiritsu/DeepSeek-Harness-plugins/releases/download/v0.3.0-rc.4.20261222.1/deepseek-ai-dsh-tools-connections-0.3.0-rc.4.tgz> |
| macOS Computer Use | `@deepseek-ai/dsh-community-cua-bundle` | macOS Computer Use (self-contained community bundle, renamed for official coexistence): includes prebuilt native helper, permission management panel, automatic PTC runtime/system checks, and built-in release updater (`0.2.0-rc.2`–`0.3.0-rc.4`); Desktop (macOS) | <https://github.com/eiritsu/DeepSeek-Harness-plugins/tree/main/packages/bundle/cua-bundle> | <https://github.com/eiritsu/DeepSeek-Harness-plugins/releases/download/v0.3.0-rc.4.20261222.1/deepseek-ai-dsh-community-cua-bundle-0.3.0-rc.4.tgz> |
| Purge & Red-Team | `@deepseek-ai/dsh-purge` | Prompt override, rule injection, and cybersecurity red-team evaluation suite with Clean & Drill docks and built-in release updater (`0.2.0-rc.2`–`0.3.0-rc.4`); Web and Desktop | <https://github.com/eiritsu/DeepSeek-Harness-plugins/tree/main/packages/bundle/purge> | <https://github.com/eiritsu/DeepSeek-Harness-plugins/releases/download/v0.3.0-rc.4.20261222.1/deepseek-ai-dsh-purge-0.3.0-rc.4.tgz> |

The `base`, `web-app`, `headless`, `sdk-app`, `sdk-minimal`, and `acp-app` bundles are application profile templates and are not listed as add-ons.

## Compatibility and package contents

Release tag `v0.3.0-rc.4.20261222.1` upgrades Calendar (`>=0.2.2-rc.1 <=0.3.0-rc.4`), Memory (`@deepseek-ai/dsh-memory`, `>=0.2.0-rc.2 <=0.3.0-rc.4`), Tools and connections (`>=0.2.0-rc.2 <=0.3.0-rc.4`), macOS Computer Use (`@deepseek-ai/dsh-community-cua-bundle`, `>=0.2.0-rc.2 <=0.3.0-rc.4`), and Purge & Red-Team (`@deepseek-ai/dsh-purge`, `>=0.2.0-rc.2 <=0.3.0-rc.4`) to support Harness `0.3.0-rc.4` while preserving backwards compatibility and adding built-in release check-and-reinstall controls on each plugin's Plugins detail page; see the [community computer-use upgrade guide](docs/upgrade-guide/v0.2.2-rc.1/community-computer-use-package/guide.md) when migrating from `@deepseek-ai/dsh-cua-bundle`. The remaining four bundles (`v0.2.2-rc.1.20261110.1`) declare compatibility with `0.2.2-rc.1`, `0.2.2-alpha.2`, `0.2.1-rc.5`, `0.2.1-rc.3`, and `0.2.1-alpha.x`. When reinstalling an already installed bundle in Desktop from a local file, uninstall the existing entry first if the official installer reports an ambiguous installation, or install directly using the Release URL. Public Harness APIs are pre-stable, and the plugins here use APIs added by this distribution; an unmodified upstream build may not be sufficient unless noted.

Release assets contain the built JavaScript, type declarations, `cordis.patch.yml`, and declared runtime assets selected by each package's `files` manifest. They do not contain the monorepo checkout or development dependencies.

## Source and license

The source packages are maintained in this repository under the paths listed above and are based on the DeepSeek Harness plugin architecture. Individual package READMEs document their configuration, behavior, and limitations. Each package is licensed under MIT; see [LICENSE](LICENSE) and the package notices for third-party terms.
