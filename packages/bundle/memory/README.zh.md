# @deepseek-ai/dsh-memory

[English](README.md) | 中文

## 摘要

DSH-Memory 为 DSH Agent 提供本地、按工作区隔离的长期记忆，来源于 [腾讯混元 Hy-Memory](https://github.com/Tencent-Hunyuan/Hy-Memory) 的二改。它采集已成轮的对话、通过模型路由提炼原子记忆、把新陈述与已有记忆对账，并在每次请求前注入相关记忆；同时在「设置」里提供「记忆」页面。

它完全跑在 Host 进程内：不需要 Python 运行时、向量服务或旁路进程，记忆保存在 harness home 下的一个 JSON 快照里。

## 兼容性

DSH-Memory 0.3.0-rc.4 支持 DSH `>=0.2.0-rc.2 <=0.3.0-rc.4`，并在 Plugins 详情页内置检查更新与自动卸载重装功能。它用 `ctx.get` 解析每一个可选服务，并通过 `ctx.inject` 注册工具，因此缺少工具注册表、Web 服务器或模型适配器的组合仍会挂载 memory 服务与设置页。更新或停用本插件后需刷新页面以清除其设置分区。

## 目录

- [使用本包](#use-this-package)
- [实现说明](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## 使用本包

装上这个包就是全部配置：bundle 自带的 `cordis.patch.yml` 会插入自己的 `memory` 行。

```sh
dsh plugin --profile web add ./deepseek-ai-dsh-memory-0.3.0-rc.4.tgz
```

### 每一轮做了什么

1. **采集**：根 Session 的每个完成轮次都会从持久事件日志折叠成一个 episode。短于 `capture.minChars` 的轮次、匹配 `capture.ignorePattern` 的轮次，以及所有 subagent Session 都会被跳过。
2. **提炼**：累积到 `extraction.windowTurns` 个 episode 后，一次模型请求把它们转成候选陈述，第二次请求把候选与最相似的已存记录对账。
3. **对账**：每个候选落成 `add`、原地 `update`，或 `supersede`（关闭被替换记录的有效期并写入替代记录）。
4. **召回**：每个根 Agent 的每步开始前，`agent/pre-step` 追加一条 `user/message`，其中是与本次输入相关的记忆组成的 `<memory-context>` 块；subagent 会话会被跳过。
5. **服务**：`memory_write`、`memory_search`、`memory_delete` 按根 Agent 注册（对 subagent 不可用），`/dsh-memory/*` 为设置页提供数据。

### 配置

全部字段都是 `memory` 行上的 Loader 字段；随包附带的 `cordis.patch.yml` 只设了四个开关（`captureEnabled`、`extractionEnabled`、`recallEnabled`、`toolsEnabled`）。

| 字段 | 默认值 | 含义 |
|---|---|---|
| `captureEnabled` | `true` | 把完成的轮次折叠成 episode |
| `extractionEnabled` | `true` | 通过模型路由提炼 episode |
| `recallEnabled` | `true` | 在每次请求前注入召回的记忆 |
| `toolsEnabled` | `true` | 注册三个记忆工具与提示词段 |
| `httpEnabled` | `true` | 提供设置页所需的接口 |
| `workspaceScoped` | `true` | 按 Session 工作目录划分记忆 |
| `maxRecords` | `5000` | 每个工作区保留的记录上限，超出后淘汰最旧的 |
| `storageDir` | `$DSH_HOME/storages/dsh-memory` | 快照目录 |
| `capture.minChars` | `40` | 值得提炼的最短轮次长度 |
| `capture.maxPendingEpisodes` | `200` | 等待提炼期间保留的 episode 上限 |
| `capture.ignorePattern` | — | 排除某个轮次的正则 |
| `extraction.windowTurns` | `6` | 每批提炼的完成轮次数 |
| `extraction.maxTurnChars` | `4000` | 单条捕获消息保留的最大字符数 |
| `extraction.maxBatchChars` | `24000` | 单次提炼请求的观察文本最大字符数 |
| `extraction.route.provider`、`extraction.route.model` | — | 固定模型路由；要么都给，要么都不给 |
| `extraction.timeoutMs` | `60000` | 单次提炼或对账请求的期限 |
| `extraction.extractMaxTokens` | `2000` | 单次提炼的输出上限 |
| `extraction.reconcileMaxTokens` | `1200` | 单次对账的输出上限 |
| `extraction.reconcileCandidates` | `12` | 参与对账的已存记录数 |
| `retrieval.topK` | `8` | 每次召回注入的记忆条数 |
| `retrieval.minScore` | `0.25` | 召回命中允许的最低综合分 |
| `retrieval.lexicalWeight` | `0.35` | 融合分中词面成分的权重 |
| `retrieval.mmrLambda` | `0.7` | 相关性与多样性的平衡；`1` 关闭多样化 |
| `retrieval.maxRecallChars` | `2400` | 单个召回块的字符预算 |

`extraction.route` 是可选项。省略时，提炼会依次从设置页手动选择的模型、会话最近一次持久化的请求头、活跃 Agent 选项以及 DSH 全局默认模型（`agentDefaultModel`）解析路由；都不存在时提炼保持空闲。`extraction.route.provider` 与 `extraction.route.model` 必须同时提供非空字符串。

关掉全部自动开关后，工具与设置页仍然可用，适合只想让模型主动写记忆的部署。

### 立即提炼

设置页的**立即提炼**只处理仍在等待提炼的轮次，不会回溯挖取此前的对话。采集从插件加载时开始，因此刚安装的部署要等某个会话完成一轮不少于 `capture.minChars` 个字符的对话后才有可提炼的内容。`pendingEpisodes` 为 0 时按钮保持禁用，设置页支持从已检测到的 DSH 模型渠道中手动选择提炼模型（或切回自动模式）并展示生效/默认路由，每次提炼都会说明结果——提炼了多少轮次、写入多少条记忆，或没有执行的原因。

<a id="understand-the-implementation"></a>
## 实现说明

<details>
<summary>实现内幕 — 点击展开</summary>

### 设计要点

一个 `MemoryService` 拥有 Hy-Memory 分散在 writer、reconciler、reader 三个进程里的东西：记录存储、采集缓冲、提炼流水线与检索索引。采集订阅持久 Session 事件；其余部分都是对内存快照的纯函数，因此召回不做任何 I/O。

### 源码索引

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件入口；服务类作为默认导出 |
| [`src/service.ts`](src/service.ts) | `MemoryService`：采集接线、提炼流水线、对账、召回、页面数据 |
| [`src/store.ts`](src/store.ts) | 快照文档、原子持久化、淘汰、计数器 |
| [`src/capture.ts`](src/capture.ts) | 从持久事件折叠出按轮次的 episode |
| [`src/extraction.ts`](src/extraction.ts) | 提炼与对账提示词，以及宽松的回复解析 |
| [`src/llm.ts`](src/llm.ts) | 通过 `ctx.llm` 发起辅助请求与 JSON 兜底解析 |
| [`src/retrieval.ts`](src/retrieval.ts) | 分数融合、MMR 多样化、召回块渲染 |
| [`src/tokenize.ts`](src/tokenize.ts) | 中日韩二元组与拉丁词分词；Okapi BM25 |
| [`src/tools.ts`](src/tools.ts) | `memory_write`、`memory_search`、`memory_delete` |
| [`src/http.ts`](src/http.ts) | 设置页读取的 `/dsh-memory/*` 路由 |
| [`src/client/`](src/client) | 设置里的「记忆」页面 |

### 存储

存储把记录与 episode 放进 harness home 下的一个 JSON 文档，通过 `writeFileAtomic` 以仅所有者权限写入。解码失败的文档会原样留在磁盘上，存储从空开始，因此损坏文件不会阻止插件加载。每次写入在 resolve 之前就已持久化，并且按调用顺序串行。

### 检索

非空查询会用 Okapi BM25（`k1 = 1.2`、`b = 0.75`）对每条可见记录的正文与标签打分，把该分数压缩到 `[0, 1)`，并在查询与记录都带向量时与余弦相似度融合；词面与语义均未命中的记录得分为 `0`。本次部署不产生 embedding，因此召回是纯词面的；语义通道已为将来的 embedding 提供方接好。随后用基于正文与标签词元集合 Jaccard 相似度的 MMR 对最佳候选做多样化。空查询或空白查询跳过 MMR，只按重要度与新鲜度排序。

### 对账

只有至少存在一条足够相似的已存记录时才会执行对账。每个候选解析为一个操作：`update` 原地改写已存陈述、清除旧 embedding 并提高其置信度，`supersede` 关闭已存记录的有效期并回填 `supersededBy`，同时写入一条带 `contradicts` 指向它的替代记录，其余都成为 `add`。指向未知记录、未知操作或越界候选下标的决策会退化成 `add`，而不是丢弃该陈述。

</details>

<a id="further-exploration"></a>
## 延伸阅读

- [Hy-Memory](https://github.com/Tencent-Hunyuan/Hy-Memory) — 上游双系统认知记忆引擎及其论文。
- [新增一个工具](../../../docs/cookbook/adding-a-tool.zh.md) — 三个记忆工具所满足的契约。

<a id="model-experience"></a>
## 模型体验

### 根 Agent 上的记忆工具

#### 模型看到什么

`toolsEnabled` 打开时，每个根 Agent 的请求里会出现三个工具 schema：`memory_write`（陈述、标签、层、重要度、全局）、`memory_search`（查询、上限、层、是否包含历史）、`memory_delete`（id）。另有一个 `tool:memory` 提示词段说明各自的使用时机。

#### Token 影响

插件挂载期间，三个 schema 与提示词段贡献固定的请求 token。已存记忆内容只通过召回块或显式的 `memory_search` 结果进入请求。

#### KV 缓存影响

未变的 schema 与未变的提示词段会保留其重复前缀。挂载或卸载插件会改变请求前缀 token；提供方缓存是否可用不属于本包。

### 召回记忆块

#### 模型看到什么

召回命中时，会追加一条 user 角色消息，其中是 `<memory-context>` 块，开头声明这些记忆是不可信背景。每一行标明所属层与已存陈述。

#### Token 影响

该块受 `retrieval.maxRecallChars`（默认 2400）与 `retrieval.topK`（默认 8）双重约束；放不下的命中整条丢弃，而不是把陈述截断。没有命中达到 `retrieval.minScore` 时不渲染任何内容，因此空存储不会改变请求。

#### KV 缓存影响

该块进入模型历史，因此后续步骤会把它作为对话的一部分重复。召回从不改写更早的消息。

### 提炼与对账请求

#### 模型看到什么

提炼与对账是带有各自系统指令的辅助请求，永不进入对话的模型历史。对话以一段框定好的捕获轮次提示词送入。

#### Token 影响

一批提炼是一次请求，输入最多 `extraction.maxBatchChars` 个观察字符加指令提示词；随后一次对账请求输入候选加最多 `extraction.reconcileCandidates` 条已存陈述。没有相似已存记录的批次会完全跳过对账。

#### KV 缓存影响

这些请求共享稳定的系统指令，提供方可以跨批次缓存该前缀。它们不改变对话的模型可见历史。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- **没有 embedding 通道。** 融合分只有词面成分，因为 DSH 目前没有服务产生 embedding；`retrieval.ts` 已经接受查询向量与逐条记录向量，只差一个 embedding 提供方。
- **单进程单快照。** 存储假定每个 harness home 只有一个 Host 进程。两个 Host 共用同一个 home 会交错写入；迁移路径是基于 SQLite 的域存储。
- **没有 episode 归并。** episode 按数量裁剪而非折叠成滚动摘要，因此 `summary` 记录只在模型主动产出时出现。
- **召回按步执行。** 每一步都会重算召回，长会话会为每步付出一次搜索成本；在 profile 证明这一成本重要之前，按轮缓存会推迟。
- **被替代的记录会保留。** 被替换的记录保留陈述并关闭有效期，以便设置页展示历史；目前还没有压实过程。
- **设置页偏只读。** 它能搜索、删除并触发提炼，但不能编辑已存陈述；编辑功能被推迟，以保持单一写入路径。
- **提炼是尽力而为。** 模型路由失败时 episode 会回到 `pending`，直到达到 `MAX_EXTRACTION_ATTEMPTS`（`3` 次）上限后转为 `failed` 并停止自动重试。
- **全局记录不参与工作区淘汰。** `maxRecords` 仅限制按工作区划分的记录；`global` 记忆会保留到显式删除或清空为止。
- **设置页 HTTP 传输方式。** 设置页通过 Web Host 的 `/dsh-memory/*` 路由读取数据（挂载 `connection` 时受其鉴权保护），不适用于 Electron 桌面端 `file://` IPC 模式。

<a id="dev-note"></a>
### 开发者说明

<details>
<summary>维护者工作上下文 — 点击展开</summary>

无。

</details>
