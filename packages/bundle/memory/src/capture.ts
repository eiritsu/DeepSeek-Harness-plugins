/**
 * Turn capture: fold durable Session events into episodes the extractor reads.
 *
 * Capture subscribes to `session/event` and accumulates one turn's user and
 * assistant text. A completed turn becomes an episode only when it carries
 * enough durable material, so command acknowledgements and tool chatter never
 * reach extraction.
 * @module @deepseek-ai/dsh-memory/capture
 */

import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type { Session, SessionEvent } from '@deepseek-ai/dsh-session'
import type { EpisodeMessage, EpisodeRecord } from './types.ts'

/**
 * Read the text blocks of one message, ignoring reasoning, images, and tool blocks.
 * @param content - the message's content blocks.
 * @returns the joined text, trimmed; empty when the message carries no text.
 */
export function messageText(content: readonly ContentBlock[]): string {
  const parts: string[] = []
  for (const block of content) {
    if (block.type === 'text') parts.push(block.text)
  }
  return parts.join('\n').trim()
}

/** One turn accumulated from Session events. */
interface TurnBuffer {
  readonly turn: number
  readonly messages: EpisodeMessage[]
}

/** Options the capture buffer needs from its owner. */
export interface CaptureOptions {
  /** Maximum characters kept per message. */
  readonly maxTurnChars: number
  /** Minimum combined captured characters for an episode to be kept. */
  readonly minChars: number
  /** Whether a turn's text is ignored by deployment pattern. */
  readonly ignored: (text: string) => boolean
  /** Receive one completed episode. */
  readonly onEpisode: (episode: EpisodeRecord) => void
  /** Receive the count of completed turns since the last reset. */
  readonly onTurnCompleted: (count: number) => void
}

/** Per-Session turn accumulator. */
export class CaptureBuffer {
  private readonly turns = new Map<string, TurnBuffer>()
  private completed = 0

  constructor(private readonly options: CaptureOptions) {}

  /** Drop every buffer, for teardown. */
  clear(): void {
    this.turns.clear()
    this.completed = 0
  }

  /**
   * Drop an open turn buffer when a Session is disposed before `turn/end`.
   * @param sessionId - Session identity to drop.
   */
  dropSession(sessionId: string): void {
    this.turns.delete(sessionId)
  }

  /** Reset the completed-turn counter after the owner dispatched a batch. */
  resetCounter(): void {
    this.completed = 0
  }

  /**
   * Fold one durable Session event into the open turn.
   * @param session - Session the event belongs to.
   * @param event - the durable event.
   */
  observe(session: Session, event: SessionEvent): void {
    switch (event.type) {
      case 'turn/start': {
        this.turns.set(session.id, { turn: event.data.turn, messages: [] })
        return
      }
      case 'user/message': {
        // Only the human prompt is durable conversation; injected context is not.
        if (event.data.source.kind !== 'user') return
        this.push(session, 'user', messageText(event.data.content))
        return
      }
      case 'assistant/message': {
        this.push(session, 'assistant', messageText(event.data.message.content))
        return
      }
      case 'turn/end': {
        const buffer = this.turns.get(session.id)
        this.turns.delete(session.id)
        if (buffer !== undefined && event.data.reason.kind !== 'error' && event.data.reason.kind !== 'aborted') {
          this.complete(session, buffer)
        }
        return
      }
      default:
        return
    }
  }

  private push(session: Session, role: EpisodeMessage['role'], text: string): void {
    if (text === '') return
    const buffer = this.turns.get(session.id)
    if (buffer === undefined) return
    const bounded = text.length > this.options.maxTurnChars ? `${text.slice(0, this.options.maxTurnChars)}…` : text
    buffer.messages.push({ role, text: bounded })
  }

  private complete(session: Session, buffer: TurnBuffer): void {
    if (buffer.messages.length === 0) return
    const combined = buffer.messages.map(message => message.text).join('\n')
    if (combined.length < this.options.minChars) return
    if (this.options.ignored(combined)) return
    const now = Date.now()
    this.completed += 1
    this.options.onEpisode({
      id: `${session.id}-${String(buffer.turn)}`,
      sessionId: session.id,
      ...session.header.cwd === undefined ? {} : { workspace: session.header.cwd },
      turn: buffer.turn,
      messages: buffer.messages,
      createdAt: now,
      extraction: { status: 'pending', attempts: 0, at: now },
    })
    this.options.onTurnCompleted(this.completed)
  }
}
