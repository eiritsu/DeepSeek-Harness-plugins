# @deepseek-ai/dsh-tools-connections

[English](README.md) | 中文

Host 组合包可在 Harness `0.2.2-rc.1`、`0.2.3-alpha.4`、`0.3.0-rc.1` 和 `0.3.0-rc.4` 上加载。插件会注册搜索服务；如需让 `web_search` 使用其中一个服务，请明确选择。插件详情页亦内置版本检查与自动卸载重装更新功能。

## 快速上手

1. **打开配置**：在「Plugins」管理列表中进入「工具与连接」详情页。
2. **配置搜索服务**：输入 Brave Search 或 Tavily API Key，增强 Agent 联网搜索能力。
3. **配置抓取工具**：输入 Firecrawl API Key，启用高质量网页正文与 Markdown 深度提取。
4. **保存生效**：填入凭据并保存后，Agent 在需要检索或抓取时将自动调用配置的服务。
