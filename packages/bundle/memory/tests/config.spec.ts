import { describe, expect, it } from 'vitest'
import { Config, compileIgnorePattern, resolveConfig } from '../src/config.ts'

describe('Config schema & resolveConfig', () => {
  it('applies documented defaults when fields are omitted', () => {
    const resolved = resolveConfig({})
    expect(resolved.captureEnabled).toBe(true)
    expect(resolved.extractionEnabled).toBe(true)
    expect(resolved.recallEnabled).toBe(true)
    expect(resolved.toolsEnabled).toBe(true)
    expect(resolved.httpEnabled).toBe(true)
    expect(resolved.workspaceScoped).toBe(true)
    expect(resolved.maxRecords).toBe(5_000)
    expect(resolved.capture.minChars).toBe(40)
    expect(resolved.capture.maxPendingEpisodes).toBe(200)
    expect(resolved.extraction.windowTurns).toBe(6)
    expect(resolved.extraction.maxTurnChars).toBe(4_000)
    expect(resolved.extraction.maxBatchChars).toBe(24_000)
    expect(resolved.retrieval.topK).toBe(8)
    expect(resolved.retrieval.minScore).toBe(0.25)
    expect(resolved.retrieval.lexicalWeight).toBe(0.35)
    expect(resolved.retrieval.mmrLambda).toBe(0.7)
    expect(resolved.retrieval.maxRecallChars).toBe(2_400)
  })

  it('compiles capture.ignorePattern and rejects invalid regexes', () => {
    expect(compileIgnorePattern(undefined)).toBeUndefined()
    const pattern = compileIgnorePattern('^/clear')
    expect(pattern?.test('/clear all')).toBe(true)
    expect(() => compileIgnorePattern('[unclosed')).toThrow(/ignorePattern/)
    expect(() => resolveConfig({ capture: { minChars: 10, maxPendingEpisodes: 10, ignorePattern: '[' } })).toThrow(/ignorePattern/)
  })

  it('rejects half-specified or empty extraction.route pairs', () => {
    expect(() => resolveConfig({ extraction: { route: { provider: 'p' } } as never })).toThrow(/supplied together/)
    expect(() => resolveConfig({ extraction: { route: { model: 'm' } } as never })).toThrow(/supplied together/)
    expect(() => Config({ extraction: { route: { provider: '', model: 'm' } } } as never)).toThrow()
    expect(() => Config({ extraction: { route: { provider: 'p', model: '' } } } as never)).toThrow()
  })
})
