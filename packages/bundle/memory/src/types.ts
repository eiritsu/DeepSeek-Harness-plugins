/**
 * Record, search, and page types shared by the DSH-Memory Host service and its
 * Settings page.
 *
 * @module @deepseek-ai/dsh-memory/types
 */

/**
 * Memory tier an entry belongs to.
 *
 * `fact` holds one reconciled atomic statement; `note` holds a user-authored
 * memo that is never reconciled; `schema` holds an induced long-term pattern
 * over many facts; `summary` holds a rolling conversation summary.
 */
export type MemoryLayer = 'fact' | 'note' | 'schema' | 'summary'

/** How one record came to exist. */
export type MemorySourceKind = 'session' | 'tool' | 'manual' | 'import'

/** Visibility partition: `global` reaches every workspace, `workspace` only its own. */
export type MemoryScope = 'global' | 'workspace'

/** One durable memory entry. */
export interface MemoryRecord {
  /** Stable opaque id, unique across every layer. */
  readonly id: string
  /** Tier this entry belongs to. */
  readonly layer: MemoryLayer
  /** Model-facing statement, already normalized for retrieval. */
  readonly text: string
  /** Unix epoch milliseconds when the record was first written. */
  readonly createdAt: number
  /** Unix epoch milliseconds of the last write to this record. */
  readonly updatedAt: number
  /** Retrieval weight in `[0, 1]`; higher-ranked memories win tie breaks. */
  readonly importance: number
  /** Extractor confidence in `[0, 1]`; reinforcement raises it. */
  readonly confidence: number
  /** Visibility partition. */
  readonly scope: MemoryScope
  /** Workspace root this record belongs to when {@link scope} is `workspace`. */
  readonly workspace?: string
  /** Session that produced the record, when one did. */
  readonly sessionId?: string
  /** Origin of the record. */
  readonly source: MemorySourceKind
  /** Free-form retrieval tags such as `preference` or `project`. */
  readonly tags: readonly string[]
  /** Unix epoch milliseconds from which the statement held. */
  readonly validFrom: number
  /** Unix epoch milliseconds at which a newer statement replaced this one. */
  readonly validUntil?: number
  /** Id of the record that superseded this one. */
  readonly supersededBy?: string
  /** Id of the record this one contradicts, when it replaced one. */
  readonly contradicts?: string
  /** Cached embedding; omitted until an embedding provider returns one. */
  readonly embedding?: readonly number[]
}

/** One captured conversation turn. */
export interface EpisodeRecord {
  /** Stable opaque id. */
  readonly id: string
  /** Session the turn belongs to. */
  readonly sessionId: string
  /** Workspace root of the session, when known. */
  readonly workspace?: string
  /** One-based turn number in the session. */
  readonly turn: number
  /** Captured messages in conversational order. */
  readonly messages: readonly EpisodeMessage[]
  /** Unix epoch milliseconds when the episode was captured. */
  readonly createdAt: number
  /** Extraction state; `done` and `skipped` are terminal. */
  readonly extraction: ExtractionState
}

/** One captured message. */
export interface EpisodeMessage {
  /** Author role. */
  readonly role: 'user' | 'assistant'
  /** Message text after trimming and the configured per-message bound. */
  readonly text: string
}

/** Extraction progress for one episode. */
export interface ExtractionState {
  /** Current phase. */
  readonly status: 'pending' | 'running' | 'done' | 'failed' | 'skipped'
  /** Dispatch attempts so far. */
  readonly attempts: number
  /** Last failure message, present after a failed attempt. */
  readonly error?: string
  /** Unix epoch milliseconds of the last transition. */
  readonly at: number
}

/** Aggregate counters for the Settings page. */
export interface MemoryStats {
  /** Total stored records. */
  readonly records: number
  /** Total captured episodes. */
  readonly episodes: number
  /** Record count per layer. */
  readonly byLayer: Readonly<Record<MemoryLayer, number>>
  /** Episodes still awaiting extraction. */
  readonly pendingEpisodes: number
  /** Unix epoch milliseconds of the last write, when the store has one. */
  readonly updatedAt?: number
}

/** One ranked search hit. */
export interface MemorySearchHit {
  /** The matched record. */
  readonly record: MemoryRecord
  /** Combined score in `[0, 1]`; higher is more relevant. */
  readonly score: number
  /** Lexical BM25 component in `[0, 1]`. */
  readonly lexical: number
  /** Embedding cosine component in `[0, 1]`, when both vectors exist. */
  readonly semantic?: number
}

/** Filters accepted by the Host search and list operations. */
export interface MemoryQuery {
  /** Free-text query; an empty query returns the most important records. */
  readonly text?: string
  /** Layers to include; omission includes every layer. */
  readonly layers?: readonly MemoryLayer[]
  /** Workspace root the caller sees; global records always match. */
  readonly workspace?: string
  /** Maximum hits returned. */
  readonly limit?: number
  /** Include records whose validity has ended. */
  readonly includeSuperseded?: boolean
  /** Minimum combined score a hit must reach. */
  readonly minScore?: number
}

/** Input accepted by the `memory_write` tool and the Host write operation. */
export interface MemoryWriteInput {
  /** Statement to remember. */
  readonly text: string
  /** Target tier; defaults to `note` for explicit writes. */
  readonly layer?: MemoryLayer
  /** Retrieval tags. */
  readonly tags?: readonly string[]
  /** Importance in `[0, 1]`. */
  readonly importance?: number
  /** Visibility partition; defaults to the workspace the caller runs in. */
  readonly scope?: MemoryScope
  /** Workspace root for a workspace-scoped write. */
  readonly workspace?: string
}

/** Why one extraction dispatch distilled nothing. */
export type MemoryExtractionSkip = 'stopped' | 'disabled' | 'no-pending' | 'no-dispatcher' | 'no-route' | 'failed'

/** Result of one on-demand extraction dispatch. */
export interface MemoryExtractionOutcome {
  /** Episodes still waiting for extraction after the call. */
  readonly pending: number
  /** Episodes distilled by the call. */
  readonly processed: number
  /** Records committed by the call. */
  readonly written: number
  /** Why nothing ran, when nothing ran. */
  readonly skipped?: MemoryExtractionSkip
  /** Failure or route message that explained a skip. */
  readonly detail?: string
}

/** Settings page payload: aggregate counters plus the newest records. */
export interface MemoryPageState {
  /** Aggregate counters. */
  readonly stats: MemoryStats
  /** Records the page renders, newest first. */
  readonly records: readonly MemoryRecord[]
  /** Whether the Host can dispatch extraction right now. */
  readonly extractionAvailable: boolean
  /** Why extraction cannot run right now, when {@link extractionAvailable} is false. */
  readonly extractionDisabledReason?: 'disabled' | 'no-dispatcher' | 'no-route'
  /** Model route extraction uses, when configured. */
  readonly extractionRoute?: { readonly provider: string; readonly model: string }
  /** Global default model selection configured in DSH, when available. */
  readonly defaultRoute?: { readonly provider: string; readonly model: string }
  /** Registered LLM providers and models discovered from DSH. */
  readonly availableProviders?: readonly MemoryProviderInfo[]
}

/** One model advertised by a registered DSH LLM provider. */
export interface MemoryProviderModelInfo {
  /** Provider-owned model id. */
  readonly id: string
  /** Human-readable display name. */
  readonly name: string
}

/** One registered DSH LLM provider and its advertised models. */
export interface MemoryProviderInfo {
  /** Registered provider route id. */
  readonly id: string
  /** Human-readable provider display name. */
  readonly name: string
  /** Models currently advertised by this provider. */
  readonly models: readonly MemoryProviderModelInfo[]
}

/** `/dsh-memory/extract` response: the refreshed page plus the dispatch result. */
export interface MemoryExtractResponse extends MemoryPageState {
  /** What the on-demand dispatch did, or why it did nothing. */
  readonly extraction: MemoryExtractionOutcome
}
