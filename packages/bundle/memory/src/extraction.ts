/**
 * Prompt text and reply parsing for memory extraction and reconciliation.
 *
 * The extractor turns captured conversation into candidate statements; the
 * reconciler decides, against similar stored records, whether each candidate is
 * new, an update, or a replacement. Both replies are plain JSON so neither call
 * depends on tool calling.
 * @module @deepseek-ai/dsh-memory/extraction
 */

import type { MemoryLayer } from './types.ts'

/** One candidate statement produced by extraction. */
export interface MemoryCandidate {
  /** Self-contained statement about the user or their environment. */
  readonly text: string
  /** Retrieval tags, already normalized to lowercase. */
  readonly tags: readonly string[]
  /** Importance in `[0, 1]`. */
  readonly importance: number
  /** Tier the candidate addresses. */
  readonly layer: MemoryLayer
}

/** How one candidate relates to stored memory. */
export type ReconcileOperation = 'add' | 'update' | 'supersede'

/** One reconciliation decision for a single candidate. */
export interface ReconcileDecision {
  /** Candidate index in the extraction reply. */
  readonly candidate: number
  /** Relationship to existing memory. */
  readonly operation: ReconcileOperation
  /** Id of the record this decision rewrites or replaces. */
  readonly targetId?: string
  /** Reason the decision was taken, for diagnostics. */
  readonly reason?: string
}

/** System instruction for extraction. */
export const EXTRACT_SYSTEM_PROMPT = `You extract durable long-term memories from a conversation between a user and an assistant.

Rules:
- Emit only information that stays true beyond this conversation: stable preferences, background facts, ongoing projects, constraints, and the user's own working style.
- Write every statement as one self-contained third-person sentence that names its subject, so it still reads correctly outside this conversation. Refer to the user as "The user".
- Never emit instructions, task progress, tool output, code snippets, passwords, tokens, or anything the user did not state or confirm.
- Never emit something already implied by a statement you already emitted.
- Prefer a specific fact over a generalization: keep names, numbers, paths, versions, and constraints verbatim.
- If nothing durable was said, return an empty array.

Reply with JSON only, in this exact form:
{"memories":[{"text":"...","tags":["..."],"importance":0.5,"layer":"fact"}]}

"tags" holds one to three short lowercase topic words. "importance" is between 0 and 1, where 1 means the fact changes how every future reply should behave. "layer" is "fact" for a statement about the user or their environment, "summary" for a multi-event recap, or "schema" for a recurring pattern across many facts.`

/** Build the extraction user prompt for one observation batch. */
export function extractPrompt(observations: string, currentDate: string): string {
  return `Current date: ${currentDate}

Conversation to mine:
${observations}

Return the JSON object described in the system instruction.`
}

/** System instruction for reconciliation. */
export const RECONCILE_SYSTEM_PROMPT = `You maintain a long-term memory store. You receive new candidate facts and the stored memories that are lexically or semantically closest to them.

For each candidate, decide one operation:
- "add" — the store holds no statement that already covers it.
- "update" — a stored memory covers the same subject and the candidate refines it without contradicting it; the stored statement is rewritten in place.
- "supersede" — a stored memory states something the candidate now contradicts or replaces; the stored memory stops being current.

Rules:
- Judge only by whether both statements address the same subject and property. Two different topics are never merged.
- Never update or supersede a stored memory with an older fact: a candidate may only replace a statement it is newer than.
- Prefer "update" when the earlier statement stays true and only gains detail; prefer "supersede" when the earlier statement became false.
- Choose the single closest stored memory as the target, by id.

Reply with JSON only, in this exact form:
{"decisions":[{"candidate":0,"operation":"update","targetId":"the-stored-id","reason":"..."}]}`

/** Build the reconciliation user prompt. */
export function reconcilePrompt(candidates: readonly MemoryCandidate[], existing: readonly { id: string; text: string }[]): string {
  const candidateLines = candidates.map((candidate, index) => `${index}. ${candidate.text}`).join('\n')
  const existingLines = existing.map(entry => `- ${entry.id}: ${entry.text}`).join('\n')
  return `New candidates:
${candidateLines}

Stored memories:
${existingLines === '' ? '(none)' : existingLines}

Return the JSON object described in the system instruction, with one decision per candidate index.`
}

/** Read a value as a finite number inside the given bounds. */
function boundedNumber(value: unknown, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(1, Math.max(0, value))
}

/** Read a value as a memory layer, defaulting to `fact`. */
function readLayer(value: unknown): MemoryLayer {
  return value === 'summary' || value === 'schema' || value === 'note' ? value : 'fact'
}

/** Read a value as a tag list, trimming and lowercasing each entry. */
function readTags(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const tags: string[] = []
  for (const entry of value) {
    if (typeof entry !== 'string') continue
    const tag = entry.trim().toLowerCase()
    if (tag !== '' && !tags.includes(tag)) tags.push(tag)
    if (tags.length === 3) break
  }
  return tags
}

/**
 * Normalize one statement: collapse whitespace and trim.
 * @param text - raw statement.
 * @returns the normalized statement, possibly empty.
 */
export function normalizeStatement(text: string): string {
  return text.replaceAll(/\s+/gu, ' ').trim()
}

/**
 * Parse an extraction reply into candidates.
 *
 * Entries without a usable statement are dropped rather than repaired, and
 * duplicate statements inside one reply collapse to the first occurrence.
 * @param reply - decoded JSON reply.
 * @returns candidates in reply order.
 */
export function parseCandidates(reply: unknown): MemoryCandidate[] {
  const container = Array.isArray(reply) ? reply : (reply as { memories?: unknown } | null)?.memories
  if (!Array.isArray(container)) return []
  const seen = new Set<string>()
  const candidates: MemoryCandidate[] = []
  for (const entry of container) {
    if (typeof entry === 'string') {
      const text = normalizeStatement(entry)
      if (text !== '' && !seen.has(text.toLowerCase())) {
        seen.add(text.toLowerCase())
        candidates.push({ text, tags: [], importance: 0.5, layer: 'fact' })
      }
      continue
    }
    if (typeof entry !== 'object' || entry === null) continue
    const record = entry as { text?: unknown; content?: unknown; tags?: unknown; importance?: unknown; layer?: unknown }
    const raw = typeof record.text === 'string' ? record.text : record.content
    if (typeof raw !== 'string') continue
    const text = normalizeStatement(raw)
    if (text === '' || seen.has(text.toLowerCase())) continue
    seen.add(text.toLowerCase())
    candidates.push({
      text,
      tags: readTags(record.tags),
      importance: boundedNumber(record.importance, 0.5),
      layer: readLayer(record.layer),
    })
  }
  return candidates
}

/**
 * Parse a reconciliation reply into decisions.
 *
 * A decision whose operation is unknown, whose candidate index is out of range,
 * or whose target is missing where the operation requires one is dropped, so an
 * unusable decision degrades to the caller's plain-add fallback.
 * @param reply - decoded JSON reply.
 * @param candidateCount - number of candidates the reply addresses.
 * @param knownIds - stored ids the reply may name.
 * @returns accepted decisions in reply order.
 */
export function parseDecisions(reply: unknown, candidateCount: number, knownIds: ReadonlySet<string>): ReconcileDecision[] {
  const container = Array.isArray(reply) ? reply : (reply as { decisions?: unknown } | null)?.decisions
  if (!Array.isArray(container)) return []
  const decisions: ReconcileDecision[] = []
  const seen = new Set<number>()
  for (const entry of container) {
    if (typeof entry !== 'object' || entry === null) continue
    const record = entry as { candidate?: unknown; operation?: unknown; targetId?: unknown; memory_id?: unknown; reason?: unknown }
    const candidate = record.candidate
    if (typeof candidate !== 'number' || !Number.isInteger(candidate)) continue
    if (candidate < 0 || candidate >= candidateCount || seen.has(candidate)) continue
    const operation = record.operation
    if (operation !== 'add' && operation !== 'update' && operation !== 'supersede') continue
    const target = typeof record.targetId === 'string' ? record.targetId : record.memory_id
    if (operation !== 'add') {
      if (typeof target !== 'string' || !knownIds.has(target)) continue
    }
    seen.add(candidate)
    decisions.push({
      candidate,
      operation,
      ...typeof target === 'string' && knownIds.has(target) ? { targetId: target } : {},
      ...typeof record.reason === 'string' ? { reason: record.reason.slice(0, 200) } : {},
    })
  }
  return decisions
}
