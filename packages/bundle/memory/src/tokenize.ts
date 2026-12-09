/**
 * Locale-aware tokenization and Okapi BM25 scoring for memory retrieval.
 *
 * Extraction-free tokenization keeps the lexical channel deterministic: CJK
 * text becomes character bigrams, other text becomes lowercase word tokens.
 * @module @deepseek-ai/dsh-memory/tokenize
 */

/** Okapi BM25 term-frequency saturation. */
export const BM25_K1 = 1.2

/** Okapi BM25 length-normalization factor. */
export const BM25_B = 0.75

const CJK = /[\u3400-\u4dbf\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/u
const WORD = /[\p{L}\p{N}_]+/gu

/** Internal marker that ends a CJK run without contributing a token. */
const RUN_BREAK = ''

/**
 * Split text into retrieval tokens.
 *
 * A CJK run of one character contributes that character; a longer run
 * contributes every overlapping character bigram. Every other letter or digit
 * run contributes one lowercase token. Punctuation and whitespace end a CJK
 * run, so two words separated by a comma never share a bigram.
 * @param text - raw text to tokenize.
 * @returns tokens in source order, with duplicates preserved.
 */
export function tokenize(text: string): string[] {
  const tokens: string[] = []
  let run = ''
  let previousWasSymbol = false
  const flushWord = (): void => {
    if (run !== '') tokens.push(run)
    run = ''
  }
  const breakRun = (): void => {
    flushWord()
    if (previousWasSymbol) return
    tokens.push(RUN_BREAK)
    previousWasSymbol = true
  }
  for (const character of text) {
    if (CJK.test(character)) {
      flushWord()
      tokens.push(character)
      previousWasSymbol = false
    } else if (/[\p{L}\p{N}_]/u.test(character)) {
      run += character.toLowerCase()
      previousWasSymbol = false
    } else breakRun()
  }
  flushWord()
  return foldCjk(tokens).filter(token => token !== RUN_BREAK)
}

const CJK_SENTINEL = /^[\u3400-\u4dbf\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]$/u

/**
 * Replace each CJK character run with its overlapping bigrams.
 * @param tokens - mixed tokens in source order.
 * @returns tokens with CJK bigrams substituted.
 */
function foldCjk(tokens: readonly string[]): string[] {
  const folded: string[] = []
  let index = 0
  while (index < tokens.length) {
    const token = tokens[index] as string
    if (token !== RUN_BREAK && !CJK_SENTINEL.test(token)) {
      folded.push(token)
      index += 1
      continue
    }
    if (token === RUN_BREAK) {
      folded.push(token)
      index += 1
      continue
    }
    let end = index
    while (end < tokens.length && CJK_SENTINEL.test(tokens[end] as string)) end += 1
    const run = tokens.slice(index, end)
    if (run.length === 1) folded.push(run[0] as string)
    else for (let offset = 0; offset < run.length - 1; offset += 1) folded.push(`${run[offset] as string}${run[offset + 1] as string}`)
    index = end
  }
  return folded
}

/**
 * Tokenize and drop duplicates, preserving first-seen order.
 * @param text - raw text to tokenize.
 * @returns distinct tokens.
 */
export function uniqueTokens(text: string): string[] {
  return [...new Set(tokenize(text))]
}

/**
 * Test whether the last word run of the text is non-empty after normalization.
 * @param text - candidate text.
 * @returns whether the text carries at least one token.
 */
export function hasToken(text: string): boolean {
  return WORD.test(text) || tokenize(text).length > 0
}

/**
 * Compute per-token document frequencies over a corpus.
 * @param documents - token arrays, one per document.
 * @returns token to occurrence-count map.
 */
export function documentFrequencies(documents: readonly (readonly string[])[]): Map<string, number> {
  const frequencies = new Map<string, number>()
  for (const document of documents) {
    for (const token of new Set(document)) frequencies.set(token, (frequencies.get(token) ?? 0) + 1)
  }
  return frequencies
}

/**
 * Score one document against the query with Okapi BM25.
 *
 * An unknown query token contributes nothing because its document frequency
 * is zero, which keeps a large corpus from rewarding absent vocabulary.
 * @param query - distinct query tokens.
 * @param document - the document's tokens.
 * @param frequencies - corpus document frequencies.
 * @param corpusSize - number of documents in the corpus.
 * @param averageLength - mean document length in tokens.
 * @returns an unbounded non-negative score.
 */
export function bm25(
  query: readonly string[],
  document: readonly string[],
  frequencies: ReadonlyMap<string, number>,
  corpusSize: number,
  averageLength: number,
): number {
  if (document.length === 0 || query.length === 0) return 0
  const counts = new Map<string, number>()
  for (const token of document) counts.set(token, (counts.get(token) ?? 0) + 1)
  const lengthNorm = averageLength <= 0 ? 1 : 1 - BM25_B + BM25_B * (document.length / averageLength)
  let score = 0
  for (const token of query) {
    const termFrequency = counts.get(token)
    if (termFrequency === undefined) continue
    const documentFrequency = frequencies.get(token) ?? 0
    const idf = Math.log(1 + (corpusSize - documentFrequency + 0.5) / (documentFrequency + 0.5))
    score += idf * ((termFrequency * (BM25_K1 + 1)) / (termFrequency + BM25_K1 * lengthNorm))
  }
  return score
}

/**
 * Map an unbounded BM25 score into `[0, 1)`.
 * @param score - raw BM25 score.
 * @returns the compressed score.
 */
export function normalizeBm25(score: number): number {
  if (!Number.isFinite(score) || score <= 0) return 0
  return score / (score + 1)
}

/**
 * Jaccard similarity of two token sets.
 * @param left - first token collection.
 * @param right - second token collection.
 * @returns similarity in `[0, 1]`.
 */
export function jaccard(left: ReadonlySet<string>, right: ReadonlySet<string>): number {
  if (left.size === 0 || right.size === 0) return 0
  let shared = 0
  for (const token of left) if (right.has(token)) shared += 1
  return shared / (left.size + right.size - shared)
}

/**
 * Cosine similarity of two equal-length vectors.
 * @param left - first vector.
 * @param right - second vector.
 * @returns similarity in `[-1, 1]`, or 0 when either vector has no magnitude.
 */
export function cosine(left: readonly number[], right: readonly number[]): number {
  if (left.length !== right.length || left.length === 0) return 0
  let dot = 0
  let leftNorm = 0
  let rightNorm = 0
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index] as number
    const b = right[index] as number
    dot += a * b
    leftNorm += a * a
    rightNorm += b * b
  }
  if (leftNorm === 0 || rightNorm === 0) return 0
  return dot / (Math.sqrt(leftNorm) * Math.sqrt(rightNorm))
}
