# Third-party notices

DSH-Memory is a TypeScript reimplementation of ideas, prompts, and pipeline structure from **Hy-Memory**, the dual-system cognitive memory engine published by Tencent Hunyuan at <https://github.com/Tencent-Hunyuan/Hy-Memory> and licensed under the Apache License 2.0.

## What was derived

- The layered memory model: captured raw turns, atomic facts, induced patterns, and summaries as distinct tiers with validity windows and supersession links.
- The two-stage write pipeline: one extraction request that proposes candidate statements, followed by one reconciliation request that decides add, update, or supersede against similar stored records.
- The extraction and reconciliation prompt rules (self-contained third-person statements, subject separation, no cross-subject merging, newer-only replacement).
- The retrieval shape: lexical BM25 plus a semantic channel fused by weight, then maximal marginal relevance for diversity.

## What was not carried over

DSH-Memory contains no Hy-Memory source code, no Python runtime, and no vendored copy of its prompts. The prompts in [`src/extraction.ts`](src/extraction.ts) were written for this package from the upstream rules; the storage layer, tokenizer, request dispatch, and every integration point belong to this package. ChromaDB, Kuzu, Qdrant, FAISS, Neo4j, the SQLite caches, the System 2 graph evolution pass, and the coding version chain are not present.

Upstream project: <https://github.com/Tencent-Hunyuan/Hy-Memory>. Upstream license: Apache License 2.0, <https://github.com/Tencent-Hunyuan/Hy-Memory/blob/main/LICENSE>.
