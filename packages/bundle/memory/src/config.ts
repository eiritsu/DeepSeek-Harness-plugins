/**
 * Validated deployment configuration for the DSH-Memory Host service.
 *
 * @module @deepseek-ai/dsh-memory/config
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'

/** Model route extraction and reconciliation dispatch through. */
export interface MemoryModelRoute {
  /** Registered provider route; omission uses the Agent default selection. */
  readonly provider?: string
  /** Provider-owned model id; omission uses the Agent default selection. */
  readonly model?: string
}

/** Extractor tuning that changes prompt cost rather than product behavior. */
export interface MemoryExtractionConfig {
  /** Captured turns accumulated before one extraction batch runs. */
  readonly windowTurns: number
  /** Maximum characters of one captured turn kept for extraction. */
  readonly maxTurnChars: number
  /** Maximum characters of the observation set sent in one extraction request. */
  readonly maxBatchChars: number
  /** Model route for extraction and reconciliation. */
  readonly route: MemoryModelRoute
  /** End-to-end deadline for one extraction or reconciliation request. */
  readonly timeoutMs: number
  /** Output-token cap for one extraction request. */
  readonly extractMaxTokens: number
  /** Output-token cap for one reconciliation request. */
  readonly reconcileMaxTokens: number
  /** Candidate memories offered to reconciliation. */
  readonly reconcileCandidates: number
}

/** Retrieval tuning for recall and the search tool. */
export interface MemoryRetrievalConfig {
  /** Memories offered to the model per recall. */
  readonly topK: number
  /** Minimum combined score a hit must reach. */
  readonly minScore: number
  /** Weight of the lexical BM25 component in the fused score. */
  readonly lexicalWeight: number
  /** MMR relevance/diversity balance; 1 disables diversification. */
  readonly mmrLambda: number
  /** Maximum characters of the rendered recall block. */
  readonly maxRecallChars: number
}

/** Capture policy: what conversation text becomes an episode. */
export interface MemoryCaptureConfig {
  /** Skip turns whose combined text is shorter than this. */
  readonly minChars: number
  /** Keep at most this many captured turns awaiting extraction. */
  readonly maxPendingEpisodes: number
  /** A turn whose text matches this expression is not captured. */
  readonly ignorePattern?: string
}

/** Complete plugin configuration. */
export interface Config {
  /** Capture conversation turns for later extraction. */
  readonly captureEnabled?: boolean
  /** Extract durable memories from captured turns through the model route. */
  readonly extractionEnabled?: boolean
  /** Inject relevant memories into each model request. */
  readonly recallEnabled?: boolean
  /** Register the memory tools for every Agent. */
  readonly toolsEnabled?: boolean
  /** Serve the Settings page's read and delete operations over HTTP. */
  readonly httpEnabled?: boolean
  /** Partition memories by the Session working directory. */
  readonly workspaceScoped?: boolean
  /** Record count retained per workspace before the oldest are dropped. */
  readonly maxRecords?: number
  /** Snapshot directory; omission uses `$DSH_HOME/storages/dsh-memory`. */
  readonly storageDir?: string
  readonly capture?: MemoryCaptureConfig
  readonly extraction?: MemoryExtractionConfig
  readonly retrieval?: MemoryRetrievalConfig
}

/** Resolved capture policy with every optional field materialized. */
export interface ResolvedCaptureConfig {
  readonly minChars: number
  readonly maxPendingEpisodes: number
  readonly ignorePattern?: RegExp
}

/** Resolved extraction policy. */
export interface ResolvedExtractionConfig {
  readonly windowTurns: number
  readonly maxTurnChars: number
  readonly maxBatchChars: number
  readonly route: MemoryModelRoute
  readonly timeoutMs: number
  readonly extractMaxTokens: number
  readonly reconcileMaxTokens: number
  readonly reconcileCandidates: number
}

/** Resolved retrieval policy. */
export interface ResolvedRetrievalConfig {
  readonly topK: number
  readonly minScore: number
  readonly lexicalWeight: number
  readonly mmrLambda: number
  readonly maxRecallChars: number
}

/** Resolved configuration with defaults applied and invariants checked. */
export interface ResolvedConfig {
  readonly captureEnabled: boolean
  readonly extractionEnabled: boolean
  readonly recallEnabled: boolean
  readonly toolsEnabled: boolean
  readonly httpEnabled: boolean
  readonly workspaceScoped: boolean
  readonly maxRecords: number
  readonly storageDir?: string
  readonly capture: ResolvedCaptureConfig
  readonly extraction: ResolvedExtractionConfig
  readonly retrieval: ResolvedRetrievalConfig
}

/** Default retained record count per workspace. */
export const DEFAULT_MAX_RECORDS = 5_000

/** Default capture window: turns accumulated before one extraction batch. */
export const DEFAULT_WINDOW_TURNS = 6

/** Default capture policy bounds. */
export const DEFAULT_CAPTURE = {
  minChars: 40,
  maxPendingEpisodes: 200,
} as const

/** Default extraction policy bounds. */
export const DEFAULT_EXTRACTION = {
  maxTurnChars: 4_000,
  maxBatchChars: 24_000,
  timeoutMs: 60_000,
  extractMaxTokens: 2_000,
  reconcileMaxTokens: 1_200,
  reconcileCandidates: 12,
} as const

/** Default retrieval policy bounds. */
export const DEFAULT_RETRIEVAL = {
  topK: 8,
  minScore: 0.25,
  lexicalWeight: 0.35,
  mmrLambda: 0.7,
  maxRecallChars: 2_400,
} as const

const RouteSchema = z.object({
  provider: z.string().min(1),
  model: z.string().min(1),
})

const CaptureSchema = z.object({
  minChars: z.number().step(1).min(0).max(100_000).default(DEFAULT_CAPTURE.minChars),
  maxPendingEpisodes: z.number().step(1).min(1).max(10_000).default(DEFAULT_CAPTURE.maxPendingEpisodes),
  ignorePattern: z.string(),
})

const ExtractionSchema = z.object({
  windowTurns: z.number().step(1).min(1).max(64).default(DEFAULT_WINDOW_TURNS),
  maxTurnChars: z.number().step(1).min(200).max(100_000).default(DEFAULT_EXTRACTION.maxTurnChars),
  maxBatchChars: z.number().step(1).min(1_000).max(400_000).default(DEFAULT_EXTRACTION.maxBatchChars),
  route: RouteSchema,
  timeoutMs: z.number().step(1).min(1_000).max(600_000).default(DEFAULT_EXTRACTION.timeoutMs),
  extractMaxTokens: z.number().step(1).min(128).max(32_000).default(DEFAULT_EXTRACTION.extractMaxTokens),
  reconcileMaxTokens: z.number().step(1).min(128).max(32_000).default(DEFAULT_EXTRACTION.reconcileMaxTokens),
  reconcileCandidates: z.number().step(1).min(1).max(100).default(DEFAULT_EXTRACTION.reconcileCandidates),
})

const RetrievalSchema = z.object({
  topK: z.number().step(1).min(1).max(50).default(DEFAULT_RETRIEVAL.topK),
  minScore: z.number().min(0).max(1).default(DEFAULT_RETRIEVAL.minScore),
  lexicalWeight: z.number().min(0).max(1).default(DEFAULT_RETRIEVAL.lexicalWeight),
  mmrLambda: z.number().min(0).max(1).default(DEFAULT_RETRIEVAL.mmrLambda),
  maxRecallChars: z.number().step(1).min(200).max(100_000).default(DEFAULT_RETRIEVAL.maxRecallChars),
})

/** Loader schema for the Host memory service. */
export const Config: z<Config> = z.object({
  captureEnabled: z.boolean().default(true),
  extractionEnabled: z.boolean().default(true),
  recallEnabled: z.boolean().default(true),
  toolsEnabled: z.boolean().default(true),
  httpEnabled: z.boolean().default(true),
  workspaceScoped: z.boolean().default(true),
  maxRecords: z.number().step(1).min(50).max(200_000).default(DEFAULT_MAX_RECORDS),
  storageDir: z.string(),
  capture: CaptureSchema,
  extraction: ExtractionSchema,
  retrieval: RetrievalSchema,
})

/**
 * Compile the configured capture-ignore pattern.
 * @param pattern - configured expression, when the deployment sets one.
 * @returns the compiled expression, or undefined when unset.
 * @throws when the expression does not compile and no longer-suppressing form exists.
 */
export function compileIgnorePattern(pattern: string | undefined): RegExp | undefined {
  if (pattern === undefined) return undefined
  try {
    return new RegExp(pattern, 'u')
  } catch (error: unknown) {
    const reason = error instanceof Error ? error.message : /* v8 ignore next -- RegExp only throws Error */ String(error)
    throw new Error(`memory: capture.ignorePattern is not a valid regular expression: ${reason}`)
  }
}

/**
 * Apply defaults and validate cross-field invariants.
 * @param config - Loader-validated plugin configuration.
 * @returns resolved configuration whose every optional field is materialized.
 */
export function resolveConfig(config: Config = {}): ResolvedConfig {
  const extraction: Partial<MemoryExtractionConfig> = config.extraction ?? {}
  const route: MemoryModelRoute = extraction.route ?? {}
  if ((route.provider === undefined) !== (route.model === undefined)) {
    throw new Error('memory: extraction.route.provider and extraction.route.model must be supplied together')
  }
  const retrieval: Partial<MemoryRetrievalConfig> = config.retrieval ?? {}
  return {
    captureEnabled: config.captureEnabled ?? true,
    extractionEnabled: config.extractionEnabled ?? true,
    recallEnabled: config.recallEnabled ?? true,
    toolsEnabled: config.toolsEnabled ?? true,
    httpEnabled: config.httpEnabled ?? true,
    workspaceScoped: config.workspaceScoped ?? true,
    maxRecords: config.maxRecords ?? DEFAULT_MAX_RECORDS,
    ...config.storageDir === undefined ? {} : { storageDir: config.storageDir },
    capture: {
      minChars: config.capture?.minChars ?? DEFAULT_CAPTURE.minChars,
      maxPendingEpisodes: config.capture?.maxPendingEpisodes ?? DEFAULT_CAPTURE.maxPendingEpisodes,
      ...config.capture?.ignorePattern === undefined
        ? {}
        : { ignorePattern: compileIgnorePattern(config.capture.ignorePattern) as RegExp },
    },
    extraction: {
      windowTurns: extraction.windowTurns ?? DEFAULT_WINDOW_TURNS,
      maxTurnChars: extraction.maxTurnChars ?? DEFAULT_EXTRACTION.maxTurnChars,
      maxBatchChars: extraction.maxBatchChars ?? DEFAULT_EXTRACTION.maxBatchChars,
      route: {
        ...route.provider === undefined ? {} : { provider: route.provider },
        ...route.model === undefined ? {} : { model: route.model },
      },
      timeoutMs: extraction.timeoutMs ?? DEFAULT_EXTRACTION.timeoutMs,
      extractMaxTokens: extraction.extractMaxTokens ?? DEFAULT_EXTRACTION.extractMaxTokens,
      reconcileMaxTokens: extraction.reconcileMaxTokens ?? DEFAULT_EXTRACTION.reconcileMaxTokens,
      reconcileCandidates: extraction.reconcileCandidates ?? DEFAULT_EXTRACTION.reconcileCandidates,
    },
    retrieval: {
      topK: retrieval.topK ?? DEFAULT_RETRIEVAL.topK,
      minScore: retrieval.minScore ?? DEFAULT_RETRIEVAL.minScore,
      lexicalWeight: retrieval.lexicalWeight ?? DEFAULT_RETRIEVAL.lexicalWeight,
      mmrLambda: retrieval.mmrLambda ?? DEFAULT_RETRIEVAL.mmrLambda,
      maxRecallChars: retrieval.maxRecallChars ?? DEFAULT_RETRIEVAL.maxRecallChars,
    },
  }
}

/** Context shape the configuration resolver reads. */
export type ConfigContext = Pick<Context, 'logger'>
