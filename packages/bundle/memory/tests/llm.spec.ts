import { describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import { MemoryLlm, decodeJsonReply } from '../src/llm.ts'

describe('decodeJsonReply', () => {
  it('decodes a bare JSON object', () => {
    expect(decodeJsonReply('{"memories":[]}')).toEqual({ memories: [] })
  })

  it('decodes a bare JSON array', () => {
    expect(decodeJsonReply('[{"a":1}]')).toEqual([{ a: 1 }])
  })

  it('decodes fenced JSON', () => {
    expect(decodeJsonReply('Here you go:\n```json\n{"a":1}\n```\nDone.')).toEqual({ a: 1 })
  })

  it('decodes a fenced block without a language tag', () => {
    expect(decodeJsonReply('```\n{"a":1}\n```')).toEqual({ a: 1 })
  })

  it('salvages one value surrounded by prose', () => {
    expect(decodeJsonReply('Sure. {"a":1} That is all.')).toEqual({ a: 1 })
  })

  it('returns undefined for empty text', () => {
    expect(decodeJsonReply('   ')).toBeUndefined()
  })

  it('returns undefined when no complete value is present', () => {
    expect(decodeJsonReply('No JSON here')).toBeUndefined()
    expect(decodeJsonReply('{"a":')).toBeUndefined()
  })

  it('accepts a scalar after prose', () => {
    expect(decodeJsonReply('The count is 3')).toBeUndefined()
  })

  it('prefers fenced or balanced blocks carrying the memory envelope over earlier prose braces', () => {
    expect(decodeJsonReply('Note {example: 1} then:\n```json\n{"foo":1}\n```\n```json\n{"memories":[{"text":"ok"}]}\n```'))
      .toEqual({ memories: [{ text: 'ok' }] })
    expect(decodeJsonReply('```json\n{bad}\n```\n```json\n{"foo":1}\n```')).toEqual({ foo: 1 })
    expect(decodeJsonReply('```json\n{bad}\n```\nfallback [1, 2]')).toEqual([1, 2])
    expect(decodeJsonReply('Prefix {"ignored":true} and {"memories":[{"text":"found"}]}'))
      .toEqual({ memories: [{ text: 'found' }] })
    expect(decodeJsonReply('Broken {not:json} then {"text":"\\"quoted\\\\"}')).toEqual({ text: '"quoted\\' })
  })
})

describe('MemoryLlm', () => {
  it('uses prepareCall, lowers reasoning effort, clamps maxTokens, and validates terminal chunks', async () => {
    const ctx = new Context()
    const captured: { config?: Record<string, unknown>; options?: Record<string, unknown> } = {}
    ctx.provide('llm', {
      resolveModelInfo: vi.fn(async () => ({
        id: 'r1',
        name: 'R1',
        maxOutputTokens: 500,
        reasoning: { efforts: [{ id: ReasoningEffortId('off'), name: 'Off' }, { id: ReasoningEffortId('high'), name: 'High' }] },
      })),
      prepareCall: vi.fn(async (config: Record<string, unknown>) => {
        captured.config = config
        return {
          config,
          stream: async function* (options: Record<string, unknown>) {
            captured.options = options
            yield { type: 'block-start', index: 0, blockType: 'text' }
            yield { type: 'text-delta', index: 0, text: '{"memories":[]}' }
            yield { type: 'block-end', index: 0, block: { type: 'text', text: '{"memories":[]}' } }
            yield { type: 'finish', reason: { kind: 'stop' } }
          },
        }
      }),
    } as never)
    const llm = new MemoryLlm(ctx)
    const out = await llm.complete({
      route: {},
      system: 'sys',
      prompt: 'hi',
      maxTokens: 2000,
      timeoutMs: 5000,
      sessionId: 'session-1',
    }, { provider: 'p', model: 'r1' })
    expect(out).toBe('{"memories":[]}')
    expect(captured.config?.maxTokens).toBe(500)
    expect(captured.config?.reasoningEffort).toBe('off')
    expect(Object.isFrozen(captured.options)).toBe(true)
    await ctx.fiber.dispose()
  })

  it('falls back to low reasoning effort when off is unavailable and rejects non-stop or tool-call replies', async () => {
    const ctx = new Context()
    ctx.provide('llm', {
      resolveModelInfo: vi.fn(async () => ({
        id: 'r2',
        name: 'R2',
        reasoning: { efforts: [{ id: ReasoningEffortId('low'), name: 'Low' }] },
      })),
      stream: async function* () {
        yield { type: 'block-start', index: 0, blockType: 'tool-call' }
        yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'c1', name: 'bash', input: {} } }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    } as never)
    const llm = new MemoryLlm(ctx)
    await expect(llm.complete({ route: {}, system: 's', prompt: 'p', maxTokens: 100, timeoutMs: 5000 }, { provider: 'p', model: 'r2' }))
      .rejects.toThrow(/requested a tool/)
    await ctx.fiber.dispose()

    const ctx2 = new Context()
    ctx2.provide('llm', {
      stream: async function* () {
        yield { type: 'finish', reason: { kind: 'max-tokens' } }
      },
    } as never)
    const llm2 = new MemoryLlm(ctx2)
    await expect(llm2.complete({ route: {}, system: 's', prompt: 'p', maxTokens: 100, timeoutMs: 5000 }, { provider: 'p', model: 'r2' }))
      .rejects.toThrow(/ended with max-tokens/)
    await ctx2.fiber.dispose()

    const ctx3 = new Context()
    const noLlm = new MemoryLlm(ctx3)
    await expect(noLlm.complete({ route: {}, system: 's', prompt: 'p', maxTokens: 100, timeoutMs: 5000 }, { provider: 'p', model: 'r' }))
      .rejects.toThrow(/not ready/)

    ctx3.provide('llm', {
      resolveModelInfo: async () => ({
        id: 'r',
        name: 'R',
        reasoning: { efforts: [{ id: ReasoningEffortId('high'), name: 'High' }] },
      }),
      prepareCall: async () => ({
        config: { provider: 'p', model: 'r' },
        stream: async function* () {
          yield { type: 'block-start', index: 0, blockType: 'text' }
          yield { type: 'text-delta', index: 0, text: 'ok' }
          yield { type: 'block-end', index: 0, block: { type: 'text', text: 'ok' } }
          yield { type: 'finish', reason: { kind: 'stop' } }
        },
      }),
    } as never)
    await expect(noLlm.complete({ route: {}, system: 's', prompt: 'p', maxTokens: 100, timeoutMs: 5000 }, { provider: 'p', model: 'r' }))
      .resolves.toBe('ok')
    await ctx3.fiber.dispose()

    const ctx4 = new Context()
    const llm4 = new MemoryLlm(ctx4)
    ctx4.provide('llm', {
      resolveModelInfo: async () => { throw new Error('unlisted') },
      stream: async function* () {
        yield { type: 'finish', reason: { kind: 'error', failure: { code: 'ERR', message: 'stream failed' } } }
      },
    } as never)
    await expect(llm4.complete({ route: {}, system: 's', prompt: 'p', maxTokens: 100, timeoutMs: 5000 }, { provider: 'p', model: 'r' }))
      .rejects.toThrow(/stream failed/)
    await ctx4.fiber.dispose()
  })
})
