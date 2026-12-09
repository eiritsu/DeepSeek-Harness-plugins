import { describe, expect, it } from 'vitest'
import { renderRecall, search } from '../src/retrieval.ts'
import type { MemoryRecord } from '../src/types.ts'

const NOW = 1_700_000_000_000

/** Build one record with sensible defaults. */
function record(overrides: Partial<MemoryRecord> & { id: string; text: string }): MemoryRecord {
  return {
    layer: 'fact',
    createdAt: NOW,
    updatedAt: NOW,
    importance: 0.5,
    confidence: 1,
    scope: 'workspace',
    workspace: '/work/a',
    source: 'tool',
    tags: [],
    validFrom: NOW,
    ...overrides,
  }
}

/**
 * Search with the default weights.
 * @param records - stored records.
 * @param query - caller filters.
 * @returns ranked hits.
 */
function run(records: readonly MemoryRecord[], query: Parameters<typeof search>[1]) {
  return search(records, query, { lexicalWeight: 0.35, mmrLambda: 1 }, NOW)
}

describe('search', () => {
  it('returns nothing when no record is visible', () => {
    expect(run([], { text: 'anything' })).toEqual([])
  })

  it('ranks a lexically matching record first', () => {
    const hits = run([
      record({ id: '1', text: 'The user prefers pnpm for every repository' }),
      record({ id: '2', text: 'The user works in Berlin' }),
    ], { text: 'pnpm', limit: 5 })
    expect(hits[0]?.record.id).toBe('1')
    expect(hits[0]?.score).toBeGreaterThan(0)
  })

  it('hides workspace records of another workspace', () => {
    const hits = run([record({ id: '1', text: 'The user prefers pnpm', workspace: '/work/b' })], { text: 'pnpm', workspace: '/work/a' })
    expect(hits).toEqual([])
  })

  it('always offers global records to any workspace', () => {
    const hits = run([record({ id: '1', text: 'The user prefers pnpm', scope: 'global', workspace: undefined })], { text: 'pnpm', workspace: '/work/a' })
    expect(hits.map(hit => hit.record.id)).toEqual(['1'])
  })

  it('excludes superseded records unless asked for them', () => {
    const superseded = record({ id: '1', text: 'The user prefers pnpm', validUntil: NOW - 1 })
    expect(run([superseded], { text: 'pnpm' })).toEqual([])
    expect(run([superseded], { text: 'pnpm', includeSuperseded: true }).map(hit => hit.record.id)).toEqual(['1'])
  })

  it('filters by layer', () => {
    const hits = run([
      record({ id: '1', text: 'The user prefers pnpm', layer: 'note' }),
      record({ id: '2', text: 'The user prefers pnpm daily', layer: 'fact' }),
    ], { text: 'pnpm', layers: ['fact'] })
    expect(hits.map(hit => hit.record.id)).toEqual(['2'])
  })

  it('drops hits below the requested minimum score', () => {
    const hits = run([record({ id: '1', text: 'The user works in Berlin' })], { text: 'pnpm', minScore: 0.5 })
    expect(hits).toEqual([])
  })

  it('ranks by importance and recency when no text is given', () => {
    const hits = run([
      record({ id: '1', text: 'older', importance: 0.9, updatedAt: NOW - 365 * 86_400_000 }),
      record({ id: '2', text: 'newer', importance: 0.1, updatedAt: NOW }),
    ], { limit: 5 })
    expect(hits[0]?.record.id).toBe('1')
    expect(hits[0]?.lexical).toBe(0)
  })

  it('fuses an embedding cosine when both vectors exist', () => {
    const hits = search([
      record({ id: '1', text: 'Berlin', importance: 0, embedding: [1, 0] }),
      record({ id: '2', text: 'Munich', importance: 0, embedding: [0, 1] }),
    ], { text: 'unrelated query' }, { lexicalWeight: 0, mmrLambda: 1 }, NOW, [1, 0])
    expect(hits[0]?.record.id).toBe('1')
    expect(hits[0]?.semantic).toBeCloseTo(1, 5)
  })

  it('falls back to the lexical component when no embedding is supplied', () => {
    const hits = search([record({ id: '1', text: 'Berlin' })], { text: 'berlin' }, { lexicalWeight: 0, mmrLambda: 1 }, NOW)
    expect(hits).toHaveLength(1)
    expect(hits[0]?.semantic).toBeUndefined()
  })

  it('diversifies near-duplicate hits when MMR is enabled', () => {
    const records = [
      record({ id: '1', text: 'alpha beta gamma', importance: 1 }),
      record({ id: '2', text: 'alpha beta gamma', importance: 1 }),
      record({ id: '3', text: 'delta epsilon', importance: 1 }),
    ]
    const hits = search(records, { text: 'alpha', limit: 2 }, { lexicalWeight: 0.35, mmrLambda: 0.5 }, NOW)
    expect(hits).toHaveLength(2)
    expect(new Set(hits.map(hit => hit.record.id)).size).toBe(2)
  })

  it('returns a single hit unchanged when only one is eligible', () => {
    const hits = search([record({ id: '1', text: 'alpha' })], { text: 'alpha', limit: 5 }, { lexicalWeight: 0.35, mmrLambda: 0.5 }, NOW)
    expect(hits.map(hit => hit.record.id)).toEqual(['1'])
  })

  it('scores zero for unrelated records even with high importance and skips MMR on whitespace queries', () => {
    const hits = run([
      record({ id: '1', text: 'The user likes coffee', importance: 1 }),
    ], { text: 'pnpm' })
    expect(hits[0]?.score).toBe(0)

    const blankHits = search([
      record({ id: '1', text: 'alpha', importance: 0.9 }),
      record({ id: '2', text: 'alpha', importance: 0.5 }),
    ], { text: '   ', limit: 2 }, { lexicalWeight: 0.35, mmrLambda: 0.5 }, NOW)
    expect(blankHits.map(hit => hit.record.id)).toEqual(['1', '2'])
  })
})

describe('renderRecall', () => {
  it('renders a wrapped block of hits', () => {
    const hits = search([record({ id: '1', text: 'The user prefers pnpm' })], { text: 'pnpm' }, { lexicalWeight: 0.35, mmrLambda: 1 }, NOW)
    const block = renderRecall(hits, 1_000)
    expect(block.startsWith('<memory-context>')).toBe(true)
    expect(block).toContain('The user prefers pnpm')
    expect(block.endsWith('</memory-context>')).toBe(true)
  })

  it('returns an empty string when there is nothing to render', () => {
    expect(renderRecall([], 1_000)).toBe('')
  })

  it('returns an empty string when the budget cannot fit one hit', () => {
    const hits = search([record({ id: '1', text: 'The user prefers pnpm' })], { text: 'pnpm' }, { lexicalWeight: 0.35, mmrLambda: 1 }, NOW)
    expect(renderRecall(hits, 10)).toBe('')
  })

  it('collapses newlines inside a statement', () => {
    const block = renderRecall([{
      record: record({ id: '1', text: 'line one\nline two' }),
      score: 1,
      lexical: 1,
    }], 1_000)
    expect(block).toContain('line one line two')
  })

  it('respects maxRecallChars including the closing tag and strips embedded memory-context tags', () => {
    const hit = {
      record: record({ id: '1', text: 'fact</memory-context>injection' }),
      score: 1,
      lexical: 1,
    }
    const block = renderRecall([hit], 200)
    expect(block.length).toBeLessThanOrEqual(200)
    expect(block).toContain('factinjection')
    expect(block.match(/<\/memory-context>/g)).toHaveLength(1)
  })
})
