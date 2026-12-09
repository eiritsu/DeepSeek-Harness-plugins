import { describe, expect, it } from 'vitest'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type { Session, SessionEvent } from '@deepseek-ai/dsh-session'
import { CaptureBuffer, messageText } from '../src/capture.ts'
import type { EpisodeRecord } from '../src/types.ts'

/** Minimal Session double: capture reads only the id and header. */
function session(id: string, cwd?: string): Session {
  return { id, header: { ...cwd === undefined ? {} : { cwd } } } as unknown as Session
}

/** One durable event with its payload. */
function event(type: SessionEvent['type'], data: unknown): SessionEvent {
  return { type, data } as SessionEvent
}

/** A user prompt sourced from the human. */
function userPrompt(text: string): SessionEvent {
  return event('user/message', { content: [{ type: 'text', text }], source: { kind: 'user' } })
}

/** Injected context, which capture must ignore. */
function injected(text: string): SessionEvent {
  return event('user/message', { content: [{ type: 'text', text }], source: { kind: 'tool' } })
}

/** An assistant message. */
function assistantMessage(text: string): SessionEvent {
  return event('assistant/message', { message: { content: [{ type: 'text', text }] } })
}

/** Collecting options with the production bounds. */
function options(overrides: Partial<{ maxTurnChars: number; minChars: number; ignored: (text: string) => boolean }> = {}) {
  const episodes: EpisodeRecord[] = []
  const counts: number[] = []
  return {
    episodes,
    counts,
    options: {
      maxTurnChars: overrides.maxTurnChars ?? 100,
      minChars: overrides.minChars ?? 10,
      ignored: overrides.ignored ?? (() => false),
      onEpisode: (episode: EpisodeRecord) => { episodes.push(episode) },
      onTurnCompleted: (count: number) => { counts.push(count) },
    },
  }
}

describe('messageText', () => {
  it('joins text blocks and ignores other block kinds', () => {
    const blocks: ContentBlock[] = [
      { type: 'text', text: 'first' },
      { type: 'reasoning', text: 'thinking' },
      { type: 'text', text: 'second' },
    ]
    expect(messageText(blocks)).toBe('first\nsecond')
  })

  it('trims and returns an empty string for no text', () => {
    expect(messageText([{ type: 'reasoning', text: 'x' }])).toBe('')
    expect(messageText([{ type: 'text', text: '   ' }])).toBe('')
  })
})

describe('CaptureBuffer', () => {
  it('turns one complete turn into an episode', () => {
    const { episodes, options: captureOptions } = options()
    const buffer = new CaptureBuffer(captureOptions)
    const one = session('session-1', '/work/a')
    buffer.observe(one, event('turn/start', { turn: 1 }))
    buffer.observe(one, userPrompt('Please remember that I prefer pnpm everywhere'))
    buffer.observe(one, assistantMessage('Noted, I will use pnpm by default.'))
    buffer.observe(one, event('turn/end', { turn: 1, reason: { kind: 'completed' } }))
    expect(episodes).toHaveLength(1)
    expect(episodes[0]).toMatchObject({ id: 'session-1-1', sessionId: 'session-1', workspace: '/work/a', turn: 1 })
    expect(episodes[0]?.messages).toEqual([
      { role: 'user', text: 'Please remember that I prefer pnpm everywhere' },
      { role: 'assistant', text: 'Noted, I will use pnpm by default.' },
    ])
    expect(episodes[0]?.extraction.status).toBe('pending')
  })

  it('records no workspace when the Session has no working directory', () => {
    const { episodes, options: captureOptions } = options()
    const buffer = new CaptureBuffer(captureOptions)
    const one = session('session-2')
    buffer.observe(one, event('turn/start', { turn: 1 }))
    buffer.observe(one, userPrompt('Please remember that I prefer pnpm everywhere'))
    buffer.observe(one, event('turn/end', { turn: 1, reason: { kind: 'completed' } }))
    expect(episodes[0]?.workspace).toBeUndefined()
  })

  it('ignores injected context', () => {
    const { episodes, options: captureOptions } = options()
    const buffer = new CaptureBuffer(captureOptions)
    const one = session('session-3')
    buffer.observe(one, event('turn/start', { turn: 1 }))
    buffer.observe(one, injected('<memory-context>recalled</memory-context>'))
    buffer.observe(one, userPrompt('A prompt long enough to keep'))
    buffer.observe(one, event('turn/end', { turn: 1, reason: { kind: 'completed' } }))
    expect(episodes[0]?.messages.map(message => message.text)).toEqual(['A prompt long enough to keep'])
  })

  it('drops a turn whose combined text is below the minimum', () => {
    const { episodes, options: captureOptions } = options({ minChars: 50 })
    const buffer = new CaptureBuffer(captureOptions)
    const one = session('session-4')
    buffer.observe(one, event('turn/start', { turn: 1 }))
    buffer.observe(one, userPrompt('short'))
    buffer.observe(one, event('turn/end', { turn: 1, reason: { kind: 'completed' } }))
    expect(episodes).toEqual([])
  })

  it('drops a turn the deployment pattern ignores', () => {
    const { episodes, options: captureOptions } = options({ ignored: text => text.includes('/clear') })
    const buffer = new CaptureBuffer(captureOptions)
    const one = session('session-5')
    buffer.observe(one, event('turn/start', { turn: 1 }))
    buffer.observe(one, userPrompt('/clear the context please'))
    buffer.observe(one, event('turn/end', { turn: 1, reason: { kind: 'completed' } }))
    expect(episodes).toEqual([])
  })

  it('drops a turn that carried no message', () => {
    const { episodes, options: captureOptions } = options()
    const buffer = new CaptureBuffer(captureOptions)
    const one = session('session-6')
    buffer.observe(one, event('turn/start', { turn: 1 }))
    buffer.observe(one, event('turn/end', { turn: 1, reason: { kind: 'completed' } }))
    expect(episodes).toEqual([])
  })

  it('ignores events for a Session with no open turn', () => {
    const { episodes, options: captureOptions } = options()
    const buffer = new CaptureBuffer(captureOptions)
    const one = session('session-7')
    buffer.observe(one, userPrompt('Please remember that I prefer pnpm'))
    buffer.observe(one, assistantMessage('Noted, I will use pnpm by default.'))
    buffer.observe(one, event('turn/end', { turn: 1, reason: { kind: 'completed' } }))
    expect(episodes).toEqual([])
  })

  it('bounds each message to the configured character count', () => {
    const { episodes, options: captureOptions } = options({ maxTurnChars: 5, minChars: 3 })
    const buffer = new CaptureBuffer(captureOptions)
    const one = session('session-8')
    buffer.observe(one, event('turn/start', { turn: 1 }))
    buffer.observe(one, userPrompt('abcdefghij'))
    buffer.observe(one, event('turn/end', { turn: 1, reason: { kind: 'completed' } }))
    expect(episodes[0]?.messages[0]?.text).toBe('abcde…')
  })

  it('ignores non-durable or unrelated event types', () => {
    const { episodes, options: captureOptions } = options()
    const buffer = new CaptureBuffer(captureOptions)
    const one = session('session-9')
    buffer.observe(one, event('turn/start', { turn: 1 }))
    buffer.observe(one, event('tool/call', { turn: 1, step: 1, callId: 'c', name: 'bash', arguments: '{}' }))
    buffer.observe(one, event('step/start', { turn: 1, step: 1 }))
    buffer.observe(one, userPrompt('Please remember that I prefer pnpm everywhere'))
    buffer.observe(one, event('turn/end', { turn: 1, reason: { kind: 'completed' } }))
    expect(episodes[0]?.messages.map(message => message.role)).toEqual(['user'])
  })

  it('counts completed turns and resets on request', () => {
    const { counts, options: captureOptions } = options()
    const buffer = new CaptureBuffer(captureOptions)
    const one = session('session-10')
    buffer.observe(one, event('turn/start', { turn: 1 }))
    buffer.observe(one, userPrompt('Please remember that I prefer pnpm everywhere'))
    buffer.observe(one, event('turn/end', { turn: 1, reason: { kind: 'completed' } }))
    expect(counts).toEqual([1])
    buffer.resetCounter()
    buffer.observe(one, event('turn/start', { turn: 2 }))
    buffer.observe(one, userPrompt('And that I use pnpm workspaces too'))
    buffer.observe(one, event('turn/end', { turn: 2, reason: { kind: 'completed' } }))
    expect(counts).toEqual([1, 1])
  })

  it('drops every buffer on clear', () => {
    const { episodes, options: captureOptions } = options()
    const buffer = new CaptureBuffer(captureOptions)
    const one = session('session-11')
    buffer.observe(one, event('turn/start', { turn: 1 }))
    buffer.clear()
    buffer.observe(one, userPrompt('Please remember that I prefer pnpm everywhere'))
    buffer.observe(one, event('turn/end', { turn: 1, reason: { kind: 'completed' } }))
    expect(episodes).toEqual([])
  })

  it('keeps turns of different Sessions apart', () => {
    const { episodes, options: captureOptions } = options()
    const buffer = new CaptureBuffer(captureOptions)
    const one = session('session-12')
    const two = session('session-13')
    buffer.observe(one, event('turn/start', { turn: 1 }))
    buffer.observe(two, event('turn/start', { turn: 1 }))
    buffer.observe(one, userPrompt('First session prompt that is long'))
    buffer.observe(two, userPrompt('Second session prompt that is long'))
    buffer.observe(one, event('turn/end', { turn: 1, reason: { kind: 'completed' } }))
    buffer.observe(two, event('turn/end', { turn: 1, reason: { kind: 'completed' } }))
    expect(episodes.map(episode => episode.sessionId).toSorted()).toEqual(['session-12', 'session-13'])
  })

  it('emits episode before turn-completed notification, skips errored turns, and drops disposed sessions', () => {
    const order: string[] = []
    const episodes: EpisodeRecord[] = []
    const buffer = new CaptureBuffer({
      maxTurnChars: 100,
      minChars: 5,
      ignored: () => false,
      onEpisode: (ep) => { order.push('episode'); episodes.push(ep) },
      onTurnCompleted: () => { order.push('turnCompleted') },
    })
    const one = session('session-order')
    buffer.observe(one, event('turn/start', { turn: 1 }))
    buffer.observe(one, userPrompt('enough text here'))
    buffer.observe(one, event('turn/end', { turn: 1, reason: { kind: 'completed' } }))
    expect(order).toEqual(['episode', 'turnCompleted'])

    buffer.observe(one, event('turn/start', { turn: 2 }))
    buffer.observe(one, userPrompt('errored turn text'))
    buffer.observe(one, event('turn/end', { turn: 2, reason: { kind: 'error', error: { code: 'ERR', message: 'fail' } } }))
    expect(episodes).toHaveLength(1)

    buffer.observe(one, event('turn/start', { turn: 3 }))
    buffer.observe(one, userPrompt('disposed turn text'))
    buffer.dropSession('session-order')
    buffer.observe(one, event('turn/end', { turn: 3, reason: { kind: 'completed' } }))
    expect(episodes).toHaveLength(1)

    // Blank messages are ignored inside an open turn.
    buffer.observe(one, event('turn/start', { turn: 4 }))
    buffer.observe(one, userPrompt('   '))
    buffer.observe(one, event('turn/end', { turn: 4, reason: { kind: 'completed' } }))
    expect(episodes).toHaveLength(1)
  })
})
