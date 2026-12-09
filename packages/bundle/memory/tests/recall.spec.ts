import { describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { agentEvents } from '@deepseek-ai/dsh-agent'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import { createRecallMessage, installRecall, lastHumanPrompt } from '../src/recall.ts'
import type { MemorySearchHit } from '../src/types.ts'

/** One durable user message sourced from the human. */
function human(text: string): UserMessage {
  return createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
}

/** One durable injected-context message. */
function injected(text: string): UserMessage {
  return createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'tool' } })
}

/** One stored hit. */
function hit(text: string): MemorySearchHit {
  return {
    record: {
      id: 'a',
      layer: 'fact',
      text,
      createdAt: 0,
      updatedAt: 0,
      importance: 1,
      confidence: 1,
      scope: 'global',
      source: 'tool',
      tags: [],
      validFrom: 0,
    },
    score: 1,
    lexical: 1,
  }
}

/** Minimal agent double: recall reads the Session only. */
function agent(cwd?: string): Agent {
  return { session: { id: 'session-1', header: cwd === undefined ? {} : { cwd } } } as unknown as Agent
}

/** Drive one pre-step through the installed listener. */
async function preStep(
  ctx: Context,
  host: Parameters<typeof installRecall>[1],
  messages: readonly UserMessage[],
  options: { abort?: boolean } = {},
): Promise<PreStepDecision> {
  installRecall(ctx, host)
  const controller = new AbortController()
  if (options.abort === true) controller.abort()
  const enter: PreStepDecision = { kind: 'enter', messages: [...messages] }
  return agentEvents(ctx, agent('/work/a')).waterfall(
    'agent/pre-step',
    { messages: [...messages], turn: 1, step: 1, signal: controller.signal },
    async () => enter,
  )
}

describe('lastHumanPrompt', () => {
  it('returns the newest human prompt', () => {
    expect(lastHumanPrompt([human('first'), injected('context'), human('second')])).toBe('second')
  })

  it('skips injected context', () => {
    expect(lastHumanPrompt([injected('context')])).toBeUndefined()
  })

  it('skips a prompt that carries no text', () => {
    expect(lastHumanPrompt([createUserMessage({ content: [], source: { kind: 'user' } })])).toBeUndefined()
  })

  it('returns undefined for an empty batch', () => {
    expect(lastHumanPrompt([])).toBeUndefined()
  })
})

describe('createRecallMessage', () => {
  it('tags the message as recalled context', () => {
    const message = createRecallMessage('<memory-context>x</memory-context>')
    expect(message.role).toBe('user')
    expect(message.source).toEqual({ kind: 'dsh-memory', form: 'recall' })
    expect(message.content).toEqual([{ type: 'text', text: '<memory-context>x</memory-context>' }])
  })
})

describe('installRecall', () => {
  it('appends one recall message ahead of the request', async () => {
    const ctx = new Context()
    const host: Parameters<typeof installRecall>[1] = {
      recall: async () => [hit('The user prefers pnpm')],
      renderRecall: () => '<memory-context>The user prefers pnpm</memory-context>',
    }
    const decision = await preStep(ctx, host, [human('what should I use?')])
    await ctx.fiber.dispose()
    expect(decision.kind).toBe('enter')
    expect(decision.kind === 'enter' ? decision.messages : []).toHaveLength(2)
    expect(decision.kind === 'enter' ? decision.messages[1]?.source : undefined).toEqual({ kind: 'dsh-memory', form: 'recall' })
  })

  it('leaves the batch untouched when nothing is recalled', async () => {
    const ctx = new Context()
    const host: Parameters<typeof installRecall>[1] = { recall: async () => [], renderRecall: () => '' }
    const decision = await preStep(ctx, host, [human('hello')])
    await ctx.fiber.dispose()
    expect(decision.kind === 'enter' ? decision.messages : []).toHaveLength(1)
  })

  it('leaves the batch untouched when the batch carries no human prompt', async () => {
    const ctx = new Context()
    const recall = vi.fn(async () => [hit('x')])
    const host: Parameters<typeof installRecall>[1] = { recall, renderRecall: () => 'block' }
    const decision = await preStep(ctx, host, [injected('only context')])
    await ctx.fiber.dispose()
    expect(decision.kind === 'enter' ? decision.messages : []).toHaveLength(1)
    expect(recall).not.toHaveBeenCalled()
  })

  it('passes through a rejected decision', async () => {
    const ctx = new Context()
    installRecall(ctx, { recall: async () => [hit('x')], renderRecall: () => 'block' })
    const decision = await agentEvents(ctx, agent()).waterfall(
      'agent/pre-step',
      { messages: [human('x')], turn: 1, step: 1, signal: new AbortController().signal },
      async () => ({ kind: 'reject' as const }),
    )
    await ctx.fiber.dispose()
    expect(decision).toEqual({ kind: 'reject' })
  })

  it('leaves the batch untouched once the turn is aborted', async () => {
    const ctx = new Context()
    const recall = vi.fn(async () => [hit('x')])
    const decision = await preStep(ctx, { recall, renderRecall: () => 'block' }, [human('x')], { abort: true })
    await ctx.fiber.dispose()
    expect(decision.kind === 'enter' ? decision.messages : []).toHaveLength(1)
    expect(recall).not.toHaveBeenCalled()
  })

  it('keeps the turn when recall fails', async () => {
    const ctx = new Context()
    const decision = await preStep(ctx, {
      recall: async () => { throw new Error('store offline') },
      renderRecall: () => 'block',
    }, [human('x')])
    const nonErrorDecision = await preStep(ctx, {
      recall: async () => { throw 'offline-string' },
      renderRecall: () => 'block',
    }, [human('x')])
    await ctx.fiber.dispose()
    expect(decision.kind === 'enter' ? decision.messages : []).toHaveLength(1)
    expect(nonErrorDecision.kind === 'enter' ? nonErrorDecision.messages : []).toHaveLength(1)
    expect(ctx.logger).toBeDefined()
  })

  it('skips recall for subagent sessions', async () => {
    const ctx = new Context()
    const recall = vi.fn(async () => [hit('The user prefers pnpm')])
    installRecall(ctx, { recall, renderRecall: () => '<memory-context>x</memory-context>' })
    const subagent = { session: { id: 'sub-1', header: { origin: 'subagent', cwd: '/work/a' } } } as unknown as Agent
    const enter: PreStepDecision = { kind: 'enter', messages: [human('hi')] }
    const decision = await agentEvents(ctx, subagent).waterfall(
      'agent/pre-step',
      { messages: [human('hi')], turn: 1, step: 1, signal: new AbortController().signal },
      async () => enter,
    )
    await ctx.fiber.dispose()
    expect(recall).not.toHaveBeenCalled()
    expect(decision.kind === 'enter' ? decision.messages : []).toHaveLength(1)
  })
})
