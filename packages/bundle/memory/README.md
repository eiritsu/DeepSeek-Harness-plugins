# @deepseek-ai/dsh-memory

English | [中文](README.zh.md)

## Summary

DSH-Memory gives DSH Agents a local, workspace-aware long-term memory derived from [Tencent Hy-Memory](https://github.com/Tencent-Hunyuan/Hy-Memory). It captures durable conversation turns, distils them into atomic memories through a model route, reconciles each new statement against what is already stored, injects the relevant memories ahead of each request, and serves a Memory page in Settings.

It runs inside the Host process: no Python runtime, no vector service, no sidecar, and one JSON snapshot under the harness home.

## Compatibility

DSH-Memory 0.3.0-rc.1 supports DSH `>=0.2.0-rc.2 <=0.3.0-rc.1` and includes built-in release update checks on its Plugins detail page. It resolves every optional service with `ctx.get` and registers its tools through `ctx.inject`, so a composition that omits the tool registry, the Web server, or the model adapter still mounts the memory service and the Settings page. Updating or disabling the plugin requires a page reload to clear its Settings section.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## Use this package

Installing the package is the whole setup: the bundle's `cordis.patch.yml` inserts its own `memory` row.

```sh
dsh plugin --profile web add ./deepseek-ai-dsh-memory-0.3.0-rc.1.tgz
```

### What it does per turn

1. **Capture.** Every completed turn of a root Session is folded from the durable event log into an episode. Turns below `capture.minChars`, turns matching `capture.ignorePattern`, and every subagent Session are skipped.
2. **Distil.** After `extraction.windowTurns` episodes accumulate, one model request turns them into candidate statements and a second reconciles those candidates against the most similar stored records.
3. **Reconcile.** Each candidate becomes an `add`, an in-place `update`, or a `supersede` that closes the replaced record's validity window and writes its replacement.
4. **Recall.** Before each root-Agent step, `agent/pre-step` appends one `user/message` carrying a `<memory-context>` block of the memories relevant to the incoming prompt. Subagent sessions are skipped.
5. **Serve.** `memory_write`, `memory_search`, and `memory_delete` are registered per root Agent (unavailable to subagents), and `/dsh-memory/*` serves the Settings page.

### Configuration

All fields are Loader fields on the `memory` row; the shipped `cordis.patch.yml` sets the four switches (`captureEnabled`, `extractionEnabled`, `recallEnabled`, `toolsEnabled`).

| Field | Default | Meaning |
|---|---|---|
| `captureEnabled` | `true` | Fold completed turns into episodes |
| `extractionEnabled` | `true` | Distil episodes through the model route |
| `recallEnabled` | `true` | Inject recalled memories ahead of each request |
| `toolsEnabled` | `true` | Register the three memory tools and the prompt section |
| `httpEnabled` | `true` | Serve the Settings page routes |
| `workspaceScoped` | `true` | Partition memories by the Session working directory |
| `maxRecords` | `5000` | Records retained per workspace before the oldest are evicted |
| `storageDir` | `$DSH_HOME/storages/dsh-memory` | Snapshot directory |
| `capture.minChars` | `40` | Shortest turn worth distilling |
| `capture.maxPendingEpisodes` | `200` | Episodes retained while waiting for extraction |
| `capture.ignorePattern` | — | Regular expression that excludes a turn |
| `extraction.windowTurns` | `6` | Completed turns per extraction batch |
| `extraction.maxTurnChars` | `4000` | Maximum characters kept per captured turn message |
| `extraction.maxBatchChars` | `24000` | Maximum observation characters per extraction request |
| `extraction.route.provider`, `extraction.route.model` | — | Pinned model route; supply both or neither |
| `extraction.timeoutMs` | `60000` | Deadline for one extraction or reconciliation request |
| `extraction.extractMaxTokens` | `2000` | Output cap for one extraction |
| `extraction.reconcileMaxTokens` | `1200` | Output cap for one reconciliation |
| `extraction.reconcileCandidates` | `12` | Stored records offered to reconciliation |
| `retrieval.topK` | `8` | Memories injected per recall |
| `retrieval.minScore` | `0.25` | Lowest combined score a recalled hit may have |
| `retrieval.lexicalWeight` | `0.35` | Weight of the lexical component in the fused score |
| `retrieval.mmrLambda` | `0.7` | Relevance/diversity balance; `1` disables diversification |
| `retrieval.maxRecallChars` | `2400` | Character budget of one recall block |

`extraction.route` is optional. When it is omitted, extraction resolves a route in order from the user-selected route in Settings, the Session's latest logged request header, the live Agent's options, and DSH's `agentDefaultModel` selection; a deployment where none supplies a route keeps extraction idle. `extraction.route.provider` and `extraction.route.model` must be supplied together as non-empty strings.

Turning every automatic switch off keeps the tools and the Settings page, which is what a deployment that only wants model-initiated memory writes wants.

### On-demand distillation

The Settings page's **Distill now** dispatches the episodes that are still waiting for extraction; it does not mine earlier conversations. Capture starts when the plugin loads, so a fresh install has nothing to distil until a Session completes a turn of at least `capture.minChars` characters. The button stays disabled while `pendingEpisodes` is zero, the page lets you select an extraction model from the detected DSH providers (or leave it automatic) and displays the active/default route, and every dispatch answers with what it did — distilled turns, written records, or the reason nothing ran.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### Design concept

One `MemoryService` owns what Hy-Memory splits across its writer, reconciler, and reader processes: the record store, the capture buffer, the extraction pipeline, and the retrieval index. Capture subscribes to durable Session events; everything else is a function over the in-memory snapshot, so a recall never performs I/O.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin entry; the service class is the default export |
| [`src/service.ts`](src/service.ts) | `MemoryService`: capture wiring, extraction pipeline, reconciliation, recall, pages |
| [`src/store.ts`](src/store.ts) | Snapshot document, atomic persistence, eviction, counters |
| [`src/capture.ts`](src/capture.ts) | Durable-event fold into per-turn episodes |
| [`src/extraction.ts`](src/extraction.ts) | Extraction and reconciliation prompts plus lenient reply parsing |
| [`src/llm.ts`](src/llm.ts) | Auxiliary model requests through `ctx.llm` and JSON recovery |
| [`src/retrieval.ts`](src/retrieval.ts) | Score fusion, MMR diversification, recall-block rendering |
| [`src/tokenize.ts`](src/tokenize.ts) | CJK bigram and latin word tokenization; Okapi BM25 |
| [`src/tools.ts`](src/tools.ts) | `memory_write`, `memory_search`, `memory_delete` |
| [`src/http.ts`](src/http.ts) | `/dsh-memory/*` routes the Settings page reads |
| [`src/client/`](src/client) | Memory page inside Settings |

### Storage

The store keeps records and episodes in one JSON document under the harness home, written through `writeFileAtomic` with owner-only permissions. A document that fails to decode stays on disk and the store starts empty, so a corrupt file never blocks plugin loading. Every write is durable before it resolves, and writes serialize in call order.

### Retrieval

A non-empty query scores each visible record with Okapi BM25 (`k1 = 1.2`, `b = 0.75`) over its text and tags, compresses that score into `[0, 1)`, and fuses it with an embedding cosine when both the query and the record carry one; records with zero lexical and semantic match score `0`. This deployment produces no embeddings, so recall is lexical; the semantic component is already wired for a future embedding provider. The best candidates are then diversified with maximal marginal relevance over token-set Jaccard similarity across text and tags. An empty or whitespace query skips MMR and ranks by importance and recency alone.

### Reconciliation

Reconciliation runs only when at least one stored record is similar enough to the candidates. Each candidate resolves to one operation: `update` rewrites the stored statement in place, clears any stale embedding, and raises its confidence, `supersede` closes the stored record's validity window while linking `supersededBy` and writes a replacement that names it in `contradicts`, and anything else becomes an `add`. A decision naming an unknown record, an unknown operation, or an out-of-range candidate index degrades to `add` rather than dropping the statement.

</details>

<a id="further-exploration"></a>
## Further Exploration

- [Hy-Memory](https://github.com/Tencent-Hunyuan/Hy-Memory) — the upstream dual-system cognitive memory engine and its papers.
- [Adding a tool](../../../docs/cookbook/adding-a-tool.md) — the contract the three memory tools satisfy.

<a id="model-experience"></a>
## Model Experience

### Memory tools on root Agents

#### What the model sees

Three tool schemas appear in each root Agent's request while `toolsEnabled` is on: `memory_write` (statement, tags, layer, importance, global), `memory_search` (query, limit, layers, includeHistorical), and `memory_delete` (id). A `tool:memory` prompt section states when each applies.

#### Token effect

The three schemas and the prompt section contribute fixed request tokens while the plugin is mounted. Stored memory content reaches a request only through a recall block or an explicit `memory_search` result.

#### KV Cache effect

Unchanged schemas and an unchanged prompt section preserve their repeated prefix. Loading or unloading the plugin changes request-prefix tokens; provider cache availability remains outside this package.

### Recalled memory block

#### What the model sees

When recall finds hits, one additional user-role message carries a `<memory-context>` block that opens with a statement that the memories are untrusted background. Each line names its layer and the stored statement.

#### Token effect

The block is bounded by `retrieval.maxRecallChars` (default 2400) and by `retrieval.topK` (default 8); hits that do not fit are dropped whole rather than truncated mid-statement. Recall renders nothing when no record reaches `retrieval.minScore`, so an empty store changes no request.

#### KV Cache effect

The block enters model history, so a later step repeats it as part of the conversation. Earlier messages are never rewritten by recall.

### Extraction and reconciliation requests

#### What the model sees

Extraction and reconciliation are auxiliary requests with their own system instructions; they never enter the conversation's model history. The conversation reaches them as one framed prompt of captured turns.

#### Token effect

One extraction batch costs one request over at most `extraction.maxBatchChars` observation characters plus the instruction prompt, then one reconciliation request over the candidates plus at most `extraction.reconcileCandidates` stored statements. A batch with no similar stored record skips reconciliation entirely.

#### KV Cache effect

These requests share a stable system instruction, so a provider can cache that prefix across batches. Nothing in them changes the conversation's model-visible history.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **No embedding channel.** The fused score is lexical only because no DSH service produces embeddings; `retrieval.ts` already accepts a query vector and per-record vectors, so an embedding provider is the only missing piece.
- **One process, one snapshot.** The store assumes a single Host process per harness home. Two Hosts sharing one home would interleave writes; a SQLite-backed domain is the migration path.
- **No episode consolidation.** Episodes are pruned by count rather than folded into a rolling summary, so `summary` records appear only when the model emits one.
- **Recall runs per step.** Every step recomputes recall, so a long session pays one search per step. A per-turn cache is deferred until a profile shows the cost matters.
- **Superseded records are retained.** A replaced record keeps its statement with a closed validity window so the Settings page can show history; there is no compaction pass yet.
- **The Settings page is read-mostly.** It searches, deletes, and triggers extraction, but it cannot edit a stored statement; editing is deferred to keep one write path.
- **Extraction is best-effort.** A failing model route returns the episode to `pending` until `MAX_EXTRACTION_ATTEMPTS` (`3`) is reached, after which the episode transitions to `failed` and stops retrying automatically.
- **Global records are exempt from per-workspace eviction.** Only workspace-scoped records are bounded by `maxRecords`; `global` memories remain until explicitly deleted or cleared.
- **Settings UI HTTP transport.** The Settings page reads `/dsh-memory/*` over the Web Host (guarded by `connection` when mounted) and is not served over Electron Desktop `file://` IPC.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
