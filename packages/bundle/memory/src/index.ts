/**
 * Host entry for DSH-Memory: a local, workspace-aware long-term memory that
 * survives across Sessions.
 *
 * The plugin is the `memory` service class, so the Loader constructs it with
 * this package's Config and the service mounts every surface itself.
 * @module @deepseek-ai/dsh-memory
 */

import { MemoryService } from './service.ts'

export { Config, resolveConfig, compileIgnorePattern } from './config.ts'
export type { Config as MemoryConfig, ResolvedConfig } from './config.ts'
export { MEMORY_ROUTE_PREFIX } from './http.ts'
export { MEMORY_SNAPSHOT_FILENAME, MEMORY_SNAPSHOT_VERSION, MemoryStore, resolveSnapshotPath, parseSnapshot } from './store.ts'
export { MemoryService, renderObservations, deduplicateCandidates } from './service.ts'
export type { ExtractionOutcome } from './service.ts'
export { renderRecall, search } from './retrieval.ts'
export { installRecall, createRecallMessage, lastHumanPrompt } from './recall.ts'
export { CaptureBuffer, messageText } from './capture.ts'
export { MemoryLlm, decodeJsonReply, MEMORY_LLM_TIMEOUT_CODE } from './llm.ts'
export { registerMemoryTools } from './tools.ts'
export { parseCandidates, parseDecisions, normalizeStatement, EXTRACT_SYSTEM_PROMPT, RECONCILE_SYSTEM_PROMPT } from './extraction.ts'
export type { MemoryCandidate, ReconcileDecision, ReconcileOperation } from './extraction.ts'
export { memoryRoutes } from './http.ts'
export { tokenize, bm25, cosine, jaccard, normalizeBm25 } from './tokenize.ts'
export type * from './types.ts'

/** Row id this bundle inserts into the profile. */
export const MEMORY_ROW_ID = 'memory'

export default MemoryService
