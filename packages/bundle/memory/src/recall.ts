/**
 * Recall: inject the memories relevant to one incoming request.
 *
 * Recall listens on the `agent/pre-step` waterfall, delegates first, then
 * appends one `user/message` carrying the recalled block. The appended message
 * is durable, so replay reconstructs exactly what the model saw.
 * @module @deepseek-ai/dsh-memory/recall
 */

import type { Context } from '@deepseek-ai/cordis'
import type { PreStepDecision } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { ContextFormed, UserMessage } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-agent'
import { messageText } from './capture.ts'
import type { MemorySearchHit } from './types.ts'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    /** Recalled long-term memory injected ahead of one request. */
    'dsh-memory': { kind: 'dsh-memory' } & ContextFormed
  }
}

/**
 * Read the last human prompt in one pre-step batch.
 *
 * Injected context also travels as a user-role message, so only a message
 * sourced from the human is a recall query.
 * @param messages - the batch entering this step.
 * @returns the most recent human prompt text, or undefined when the batch has none.
 */
export function lastHumanPrompt(messages: readonly UserMessage[]): string | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index] as UserMessage
    if (message.source.kind !== 'user') continue
    const text = messageText(message.content)
    if (text !== '') return text
  }
  return undefined
}

/**
 * Build the durable recall message.
 * @param block - rendered recall block.
 * @returns one user-role message sourced from this plugin.
 */
export function createRecallMessage(block: string): UserMessage {
  return createUserMessage({
    content: [{ type: 'text', text: block }],
    source: { kind: 'dsh-memory', form: 'recall' },
  })
}

/** What recall needs from the memory service. */
export interface RecallHost {
  /**
   * Read the memories relevant to one prompt.
   * @param prompt - the incoming human prompt.
   * @param workspace - workspace root of the requesting Agent.
   * @param signal - cancellation owned by the turn.
   * @returns ranked hits, already thresholded and bounded.
   */
  recall(prompt: string, workspace: string | undefined, signal: AbortSignal): Promise<MemorySearchHit[]>
  /**
   * Render hits into the model-facing block.
   * @param hits - ranked hits.
   * @returns the block text, or an empty string when nothing should be injected.
   */
  renderRecall(hits: readonly MemorySearchHit[]): string
}

/**
 * Install the recall listener.
 * @param ctx - Host context owning the listener.
 * @param host - the memory service.
 * @returns the exact Cordis disposer.
 */
export function installRecall(ctx: Context, host: RecallHost): () => void {
  return ctx.on('agent/pre-step', async ({ agent, signal }, next): Promise<PreStepDecision> => {
    const decision = await next()
    if (decision.kind === 'reject' || signal.aborted) return decision
    if (agent.session.header.origin === 'subagent') return decision
    const prompt = lastHumanPrompt(decision.messages)
    if (prompt === undefined) return decision
    let block: string
    try {
      const hits = await host.recall(prompt, agent.session.header.cwd, signal)
      block = host.renderRecall(hits)
    } catch (error: unknown) {
      // Recall is advisory: a failing store or embedding call must not fail the turn.
      ctx.logger.warn(`memory: recall skipped for session "${agent.session.id}": ${error instanceof Error ? error.message : String(error)}`)
      return decision
    }
    if (block === '') return decision
    return { ...decision, messages: [...decision.messages, createRecallMessage(block)] }
  })
}
