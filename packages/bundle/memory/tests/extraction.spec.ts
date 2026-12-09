import { describe, expect, it } from 'vitest'
import {
  EXTRACT_SYSTEM_PROMPT,
  RECONCILE_SYSTEM_PROMPT,
  extractPrompt,
  normalizeStatement,
  parseCandidates,
  parseDecisions,
  reconcilePrompt,
} from '../src/extraction.ts'

describe('extractPrompt', () => {
  it('frames the observations with the current date', () => {
    const prompt = extractPrompt('User: I use pnpm', '2026-01-02')
    expect(prompt).toContain('Current date: 2026-01-02')
    expect(prompt).toContain('User: I use pnpm')
  })

  it('states the reply contract in the system prompt', () => {
    expect(EXTRACT_SYSTEM_PROMPT).toContain('{"memories"')
    expect(EXTRACT_SYSTEM_PROMPT).toContain('third-person')
  })
})

describe('reconcilePrompt', () => {
  it('numbers the candidates and lists the stored records', () => {
    const prompt = reconcilePrompt(
      [{ text: 'The user prefers pnpm', tags: [], importance: 0.5, layer: 'fact' }],
      [{ id: 'stored-1', text: 'The user prefers npm' }],
    )
    expect(prompt).toContain('0. The user prefers pnpm')
    expect(prompt).toContain('- stored-1: The user prefers npm')
  })

  it('marks an empty store explicitly', () => {
    expect(reconcilePrompt([{ text: 'x', tags: [], importance: 0.5, layer: 'fact' }], [])).toContain('(none)')
  })

  it('names the three accepted operations in the system prompt', () => {
    for (const operation of ['"add"', '"update"', '"supersede"']) expect(RECONCILE_SYSTEM_PROMPT).toContain(operation)
  })
})

describe('normalizeStatement', () => {
  it('collapses whitespace and trims', () => {
    expect(normalizeStatement('  a \n\t b  ')).toBe('a b')
  })
})

describe('parseCandidates', () => {
  it('reads the documented reply form', () => {
    const candidates = parseCandidates({
      memories: [{ text: 'The user prefers pnpm', tags: ['tooling'], importance: 0.9, layer: 'fact' }],
    })
    expect(candidates).toEqual([{ text: 'The user prefers pnpm', tags: ['tooling'], importance: 0.9, layer: 'fact' }])
  })

  it('accepts a bare array and string entries', () => {
    expect(parseCandidates(['The user prefers pnpm']).map(candidate => candidate.text)).toEqual(['The user prefers pnpm'])
    expect(parseCandidates(['   ', { text: 123 }])).toEqual([])
  })

  it('accepts `content` as the statement field', () => {
    expect(parseCandidates({ memories: [{ content: 'The user prefers pnpm' }] })[0]?.text).toBe('The user prefers pnpm')
  })

  it('returns nothing for a reply without candidates', () => {
    expect(parseCandidates(undefined)).toEqual([])
    expect(parseCandidates({ memories: 'nope' })).toEqual([])
    expect(parseCandidates({ memories: [42, null] })).toEqual([])
  })

  it('drops duplicate statements inside one reply', () => {
    const candidates = parseCandidates({ memories: [{ text: 'Same fact' }, { text: 'same FACT' }] })
    expect(candidates).toHaveLength(1)
  })

  it('clamps importance and normalizes tags', () => {
    const [candidate] = parseCandidates({ memories: [{ text: 'x', importance: 5, tags: ['A', 'a', 'B', 'C', 'D'] }] })
    expect(candidate?.importance).toBe(1)
    expect(candidate?.tags).toEqual(['a', 'b', 'c'])
  })

  it('falls back to the fact layer for an unknown layer', () => {
    expect(parseCandidates({ memories: [{ text: 'x', layer: 'intention' }] })[0]?.layer).toBe('fact')
  })

  it('keeps a known layer', () => {
    expect(parseCandidates({ memories: [{ text: 'x', layer: 'schema' }] })[0]?.layer).toBe('schema')
  })

  it('ignores a non-numeric importance', () => {
    expect(parseCandidates({ memories: [{ text: 'x', importance: 'high' }] })[0]?.importance).toBe(0.5)
  })

  it('ignores non-string tags and empty tags', () => {
    expect(parseCandidates({ memories: [{ text: 'x', tags: [1, '  ', 'ok'] }] })[0]?.tags).toEqual(['ok'])
    expect(parseCandidates({ memories: [{ text: 'x', tags: 'ok' }] })[0]?.tags).toEqual([])
  })
})

describe('parseDecisions', () => {
  const ids = new Set(['stored-1'])

  it('accepts a documented decision', () => {
    expect(parseDecisions({ decisions: [{ candidate: 0, operation: 'update', targetId: 'stored-1', reason: 'refines' }] }, 1, ids))
      .toEqual([{ candidate: 0, operation: 'update', targetId: 'stored-1', reason: 'refines' }])
  })

  it('accepts the snake_case target field', () => {
    expect(parseDecisions({ decisions: [{ candidate: 0, operation: 'supersede', memory_id: 'stored-1' }] }, 1, ids)[0]?.targetId).toBe('stored-1')
  })

  it('accepts a plain add without a target', () => {
    expect(parseDecisions({ decisions: [{ candidate: 0, operation: 'add' }] }, 1, ids)).toEqual([{ candidate: 0, operation: 'add' }])
    expect(parseDecisions([{ candidate: 0, operation: 'add' }], 1, ids)).toEqual([{ candidate: 0, operation: 'add' }])
  })

  it('rejects an out-of-range candidate index', () => {
    expect(parseDecisions({ decisions: [{ candidate: 3, operation: 'add' }] }, 1, ids)).toEqual([])
  })

  it('rejects a non-integer candidate index', () => {
    expect(parseDecisions({ decisions: [{ candidate: 0.5, operation: 'add' }] }, 1, ids)).toEqual([])
  })

  it('rejects an unknown operation', () => {
    expect(parseDecisions({ decisions: [{ candidate: 0, operation: 'delete' }] }, 1, ids)).toEqual([])
  })

  it('rejects a rewrite whose target is not in the store', () => {
    expect(parseDecisions({ decisions: [{ candidate: 0, operation: 'update', targetId: 'missing' }] }, 1, ids)).toEqual([])
  })

  it('keeps the first decision for one candidate', () => {
    const decisions = parseDecisions({
      decisions: [{ candidate: 0, operation: 'add' }, { candidate: 0, operation: 'add' }],
    }, 1, ids)
    expect(decisions).toHaveLength(1)
  })

  it('returns nothing for a malformed reply', () => {
    expect(parseDecisions(undefined, 1, ids)).toEqual([])
    expect(parseDecisions({ decisions: {} }, 1, ids)).toEqual([])
    expect(parseDecisions({ decisions: [null, 3] }, 1, ids)).toEqual([])
  })

  it('truncates a long reason', () => {
    const reason = 'x'.repeat(500)
    expect(parseDecisions({ decisions: [{ candidate: 0, operation: 'add', reason }] }, 1, ids)[0]?.reason).toHaveLength(200)
  })
})
