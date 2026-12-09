import { describe, expect, it } from 'vitest'
import {
  BM25_B,
  BM25_K1,
  bm25,
  cosine,
  documentFrequencies,
  hasToken,
  jaccard,
  normalizeBm25,
  tokenize,
  uniqueTokens,
} from '../src/tokenize.ts'

describe('tokenize', () => {
  it('lowercases latin word runs and drops punctuation', () => {
    expect(tokenize('The User prefers pnpm, over NPM!')).toEqual(['the', 'user', 'prefers', 'pnpm', 'over', 'npm'])
  })

  it('folds CJK runs into overlapping bigrams', () => {
    expect(tokenize('记忆系统')).toEqual(['记忆', '忆系', '系统'])
  })

  it('keeps a lone CJK character as its own token', () => {
    expect(tokenize('好')).toEqual(['好'])
  })

  it('folds two CJK runs separated by punctuation independently', () => {
    expect(tokenize('记忆，系统')).toEqual(['记忆', '系统'])
  })

  it('separates CJK from adjacent latin runs', () => {
    expect(tokenize('用pnpm构建')).toEqual(['用', 'pnpm', '构建'])
  })

  it('returns no tokens for punctuation-only text', () => {
    expect(tokenize('!!! ---')).toEqual([])
  })

  it('preserves duplicates in source order', () => {
    expect(tokenize('a a b')).toEqual(['a', 'a', 'b'])
  })
})

describe('uniqueTokens', () => {
  it('keeps first-seen order without duplicates', () => {
    expect(uniqueTokens('a b a c b')).toEqual(['a', 'b', 'c'])
  })
})

describe('hasToken', () => {
  it('accepts text with at least one word run', () => {
    expect(hasToken('abc')).toBe(true)
  })

  it('accepts CJK text', () => {
    expect(hasToken('记忆')).toBe(true)
  })

  it('rejects blank text', () => {
    expect(hasToken('   ')).toBe(false)
  })
})

describe('documentFrequencies', () => {
  it('counts each token once per document', () => {
    const frequencies = documentFrequencies([['a', 'a', 'b'], ['a']])
    expect(frequencies.get('a')).toBe(2)
    expect(frequencies.get('b')).toBe(1)
  })
})

describe('bm25', () => {
  const corpus = [['alpha', 'beta'], ['beta', 'gamma'], ['delta']]
  const frequencies = documentFrequencies(corpus)

  it('scores a matching document above zero', () => {
    expect(bm25(['beta'], ['beta', 'gamma'], frequencies, corpus.length, 1.67)).toBeGreaterThan(0)
  })

  it('returns zero when the query shares no token', () => {
    expect(bm25(['omega'], ['beta', 'gamma'], frequencies, corpus.length, 1.67)).toBe(0)
    expect(bm25(['zeta'], ['zeta'], frequencies, corpus.length, 1.67)).toBeGreaterThan(0)
  })

  it('returns zero for an empty document or an empty query', () => {
    expect(bm25([], ['beta'], frequencies, corpus.length, 1.67)).toBe(0)
    expect(bm25(['beta'], [], frequencies, corpus.length, 1.67)).toBe(0)
  })

  it('treats a zero average length as the length-neutral case', () => {
    expect(bm25(['beta'], ['beta'], frequencies, corpus.length, 0)).toBeGreaterThan(0)
  })

  it('prefers the shorter document when both match once', () => {
    const long = bm25(['beta'], ['beta', 'x', 'y', 'z'], frequencies, corpus.length, 2)
    const short = bm25(['beta'], ['beta'], frequencies, corpus.length, 2)
    expect(short).toBeGreaterThan(long)
  })

  it('exposes the standard Okapi constants', () => {
    expect(BM25_K1).toBe(1.2)
    expect(BM25_B).toBe(0.75)
  })
})

describe('normalizeBm25', () => {
  it('compresses a positive score below one', () => {
    expect(normalizeBm25(3)).toBeCloseTo(0.75, 5)
  })

  it('maps non-positive and non-finite input to zero', () => {
    expect(normalizeBm25(0)).toBe(0)
    expect(normalizeBm25(-2)).toBe(0)
    expect(normalizeBm25(Number.POSITIVE_INFINITY)).toBe(0)
  })
})

describe('jaccard', () => {
  it('measures set overlap', () => {
    expect(jaccard(new Set(['a', 'b']), new Set(['b', 'c']))).toBeCloseTo(1 / 3, 5)
  })

  it('returns zero when either set is empty', () => {
    expect(jaccard(new Set(), new Set(['a']))).toBe(0)
  })

  it('returns one for identical sets', () => {
    expect(jaccard(new Set(['a']), new Set(['a']))).toBe(1)
  })
})

describe('cosine', () => {
  it('returns one for identical vectors', () => {
    expect(cosine([1, 2], [1, 2])).toBeCloseTo(1, 6)
  })

  it('returns zero for mismatched lengths or a zero vector', () => {
    expect(cosine([1], [1, 2])).toBe(0)
    expect(cosine([], [])).toBe(0)
    expect(cosine([0, 0], [1, 1])).toBe(0)
  })
})
