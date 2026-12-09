/**
 * Auxiliary model requests for memory extraction and reconciliation.
 *
 * Every request is one auxiliary call whose provider route is either configured
 * explicitly or inherited from the Agent that triggered the work. Outputs are
 * parsed as JSON with a lenient salvage path, because a model reply that frames
 * JSON in prose must not lose an otherwise usable extraction.
 * @module @deepseek-ai/dsh-memory/llm
 */

import type { Context } from '@deepseek-ai/cordis'
import { BlockAssembler, ReasoningEffortId, createUserMessage } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, Message } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { deadline } from '@deepseek-ai/dsh-timeout'
import type { MemoryModelRoute } from './config.ts'

/** Stable failure code for an auxiliary memory request that exceeded its deadline. */
export const MEMORY_LLM_TIMEOUT_CODE = 'DSH_MEMORY_TIMEOUT'

/** One request description accepted by {@link MemoryLlm.complete}. */
export interface MemoryLlmRequest {
  /** Model route; omission falls back to the calling Agent's selection. */
  readonly route: MemoryModelRoute
  /** Model-facing system instruction. */
  readonly system: string
  /** Model-facing user content. */
  readonly prompt: string
  /** Output-token cap. */
  readonly maxTokens: number
  /** End-to-end deadline in milliseconds. */
  readonly timeoutMs: number
  /** Optional owning Session id for adapter/replay attribution. */
  readonly sessionId?: string
  /** Cancellation owned by the caller. */
  readonly signal?: AbortSignal
}

/** The model route one request actually used. */
export interface ResolvedMemoryRoute {
  readonly provider: string
  readonly model: string
}

/** Provider-shaped request the model route owner contributes. */
export interface MemoryModelRouteSource {
  /** Read the route the Agent would use for its own request. */
  selection(): ResolvedMemoryRoute | undefined
}

/**
 * Dispatch auxiliary model calls through `ctx.llm`.
 *
 * The route comes from explicit configuration first and the calling Agent's
 * selection second; neither present rejects before any provider I/O.
 */
export class MemoryLlm {
  constructor(private readonly ctx: Context) {}

  /**
   * Resolve the route one request uses.
   *
   * Explicit configuration wins; otherwise the first source that names a
   * complete route is inherited.
   * @param configured - configured route, when the deployment pins one.
   * @param sources - fallback sources in precedence order.
   * @returns the route to dispatch through.
   * @throws when neither configuration nor a source names a complete route.
   */
  route(configured: MemoryModelRoute, ...sources: (MemoryModelRouteSource | undefined)[]): ResolvedMemoryRoute {
    if (configured.provider !== undefined && configured.model !== undefined) {
      return { provider: configured.provider, model: configured.model }
    }
    for (const source of sources) {
      const selected = source?.selection()
      if (selected !== undefined) return selected
    }
    throw new Error('memory: no model route is available; set extraction.route.provider and extraction.route.model in the plugin configuration')
  }

  /**
   * Stream one auxiliary request and return its complete text.
   * @param request - system instruction, prompt, and bounds.
   * @param route - resolved provider route.
   * @returns the assembled assistant text.
   * @throws when the stream ends in any state other than `stop`.
   */
  async complete(request: MemoryLlmRequest, route: ResolvedMemoryRoute): Promise<string> {
    const llm = this.ctx.get('llm')
    if (llm === undefined) throw new Error('memory: the model dispatcher is not ready')
    const messages: Message[] = [createUserMessage({
      content: [{ type: 'text', text: request.prompt }],
      source: { kind: 'dsh-memory', form: 'instructions' },
    })]
    using callDeadline = deadline(request.signal, request.timeoutMs, MEMORY_LLM_TIMEOUT_CODE)
    callDeadline.signal.throwIfAborted()
    let reasoningEffort: ReturnType<typeof ReasoningEffortId> | undefined
    let maxTokens = request.maxTokens
    if (typeof llm.resolveModelInfo === 'function') {
      try {
        const info = await llm.resolveModelInfo(route.provider, route.model, callDeadline.signal)
        if (info.maxOutputTokens !== undefined && info.maxOutputTokens >= 1) {
          maxTokens = Math.min(maxTokens, info.maxOutputTokens)
        }
        const efforts = info.reasoning?.efforts
        if (efforts !== undefined) {
          if (efforts.some(effort => effort.id === 'off')) reasoningEffort = ReasoningEffortId('off')
          else if (efforts.some(effort => effort.id === 'low')) reasoningEffort = ReasoningEffortId('low')
        }
      } catch {
        // Catalog discovery is advisory: unlisted models or minimal test doubles still resolve through prepareCall/stream.
      }
    }
    const callConfig = {
      provider: route.provider,
      model: route.model,
      maxTokens,
      ...reasoningEffort === undefined ? {} : { reasoningEffort },
    }
    const prepared = typeof llm.prepareCall === 'function'
      ? await llm.prepareCall(callConfig, callDeadline.signal)
      : undefined
    const resolvedConfig = prepared?.config ?? callConfig
    Object.freeze(messages)
    const options: GenerateOptions = Object.freeze({
      provider: resolvedConfig.provider,
      model: resolvedConfig.model,
      ...resolvedConfig.reasoningEffort === undefined ? {} : { reasoningEffort: resolvedConfig.reasoningEffort },
      messages,
      system: request.system,
      ...resolvedConfig.maxTokens === undefined ? {} : { maxTokens: resolvedConfig.maxTokens },
      ...request.sessionId === undefined ? {} : { sessionId: SessionId(request.sessionId) },
      signal: callDeadline.signal,
    })
    callDeadline.signal.throwIfAborted()
    const assembler = new BlockAssembler()
    const stream = prepared !== undefined ? prepared.stream(options) : llm.stream(options)
    for await (const chunk of stream) {
      callDeadline.signal.throwIfAborted()
      assembler.push(chunk)
    }
    callDeadline.signal.throwIfAborted()
    const finish = assembler.finish
    if (finish.kind !== 'stop') {
      const detail = 'failure' in finish ? finish.failure.message : finish.kind
      throw new Error(`memory: the model stream ended with ${finish.kind}: ${detail}`)
    }
    const blocks = assembler.blocks()
    if (blocks.some(block => block.type === 'tool-call')) {
      throw new Error('memory: the auxiliary model reply unexpectedly requested a tool')
    }
    return blocks
      .filter(block => block.type === 'text')
      .map(block => block.text)
      .join('')
  }
}

/** One value the model emitted as JSON, decoded without imposing a schema. */
export type JsonReply = null | boolean | number | string | JsonReply[] | { readonly [key: string]: JsonReply }

/**
 * Decode the first complete JSON value in a model reply.
 *
 * A reply is accepted when it is JSON, when it is fenced JSON, or when it
 * carries one complete JSON object or array inside surrounding prose. Nothing is
 * repaired: a truncated value is rejected rather than silently reinterpreted.
 * @param text - complete model text.
 * @returns the decoded value, or undefined when no complete value is present.
 */
export function decodeJsonReply(text: string): JsonReply | undefined {
  const trimmed = text.trim()
  if (trimmed === '') return undefined
  const fenced = [...trimmed.matchAll(/```(?:json)?\s*([\s\S]*?)```/giu)]
    .map(match => match[1]?.trim())
    .filter((block): block is string => block !== undefined && block !== '')
  const candidates = [trimmed, ...fenced]
  const parsedFenced: JsonReply[] = []
  for (const candidate of candidates) {
    try {
      const decoded = JSON.parse(candidate) as JsonReply
      if (candidate === trimmed) return decoded
      parsedFenced.push(decoded)
    } catch (_notCompleteJson: unknown) {
      continue
    }
  }
  const preferredFenced = parsedFenced.find(hasMemoryEnvelope)
  if (preferredFenced !== undefined) return preferredFenced
  if (parsedFenced.length > 0) return parsedFenced[0]
  for (const candidate of candidates) {
    const salvaged = firstBalancedValue(candidate)
    if (salvaged !== undefined) return salvaged
  }
  return undefined
}

/** Whether a decoded JSON value matches the expected extraction/reconciliation envelope. */
function hasMemoryEnvelope(value: JsonReply): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  return 'memories' in value || 'decisions' in value
}

/**
 * Find the first syntactically complete JSON object or array in a text.
 * @param text - text that may carry prose around one JSON value.
 * @returns the decoded value, or undefined when no brace-delimited value closes.
 */
function firstBalancedValue(text: string): JsonReply | undefined {
  let fallback: JsonReply | undefined
  for (let start = 0; start < text.length; start += 1) {
    const opener = text[start]
    if (opener !== '{' && opener !== '[') continue
    const closer = opener === '{' ? '}' : ']'
    let depth = 0
    let inString = false
    let escaped = false
    for (let index = start; index < text.length; index += 1) {
      const character = text[index]
      if (escaped) {
        escaped = false
        continue
      }
      if (character === '\\' && inString) {
        escaped = true
        continue
      }
      if (character === '"') {
        inString = !inString
        continue
      }
      if (inString) continue
      if (character === opener) depth += 1
      else if (character === closer) {
        depth -= 1
        if (depth !== 0) continue
        try {
          const parsed = JSON.parse(text.slice(start, index + 1)) as JsonReply
          if (hasMemoryEnvelope(parsed)) return parsed
          fallback ??= parsed
          break
        } catch (_unbalancedCandidate: unknown) {
          break
        }
      }
    }
  }
  return fallback
}
