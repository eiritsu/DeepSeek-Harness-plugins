/**
 * Local HTTP surface the Settings page reads and writes.
 *
 * The page runs in the browser, so it reaches the Host over the Web server's
 * named routes rather than a Cordis service. Every route answers JSON and owns
 * the whole response including failures.
 * @module @deepseek-ai/dsh-memory/http
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { MemoryService } from './service.ts'
import type { MemoryPageState, MemoryRecord } from './types.ts'

/** Route prefix owned by this plugin. */
export const MEMORY_ROUTE_PREFIX = '/dsh-memory'

/** Largest accepted request body, in bytes. */
const BODY_LIMIT_BYTES = 16 * 1024

/** Newest records the page shows in one response. */
const PAGE_RECORD_LIMIT = 200

/** One JSON response body. */
type Reply = Record<string, unknown>

/** Render a caught failure as text. */
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Optional request admission check bridged from the Host connection service. */
export interface MemoryHttpOptions {
  /** Return an HTTP rejection status when a request fails Host/Origin/auth checks. */
  readonly admit?: (req: IncomingMessage) => 401 | 403 | undefined
}

/** Write one JSON response. */
function send(res: ServerResponse, status: number, body: Reply): void {
  const payload = `${JSON.stringify(body)}\n`
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  })
  res.end(payload)
}

/** Reject unauthenticated or untrusted requests when an admission fence is mounted. */
function rejected(req: IncomingMessage, res: ServerResponse, options: MemoryHttpOptions | undefined): boolean {
  const status = options?.admit?.(req)
  if (status === undefined) return false
  send(res, status, { error: status === 401 ? 'unauthorized' : 'forbidden' })
  return true
}

/** Verify that a POST request carries `application/json`. */
function requireJsonContentType(req: IncomingMessage, res: ServerResponse): boolean {
  const raw = req.headers['content-type']
  const essence = typeof raw === 'string' ? raw.split(';', 1)[0]?.trim().toLowerCase() : undefined
  if (essence === 'application/json') return true
  send(res, 415, { error: 'content-type must be application/json' })
  return false
}

/** Read and decode one JSON request body. */
async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buffer = chunk as Buffer
    size += buffer.length
    if (size > BODY_LIMIT_BYTES) throw new Error(`request body exceeds ${String(BODY_LIMIT_BYTES)} bytes`)
    chunks.push(buffer)
  }
  if (size === 0) return {}
  const decoded: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  if (typeof decoded !== 'object' || decoded === null || Array.isArray(decoded)) {
    throw new Error('request body must be a JSON object')
  }
  return decoded as Record<string, unknown>
}

/** Project one record into the page's wire form. */
function wireRecord(record: MemoryRecord): Record<string, unknown> {
  return {
    id: record.id,
    layer: record.layer,
    text: record.text,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    importance: record.importance,
    confidence: record.confidence,
    scope: record.scope,
    ...record.workspace === undefined ? {} : { workspace: record.workspace },
    source: record.source,
    tags: record.tags,
    validFrom: record.validFrom,
    ...record.validUntil === undefined ? {} : { validUntil: record.validUntil },
    ...record.supersededBy === undefined ? {} : { supersededBy: record.supersededBy },
    ...record.contradicts === undefined ? {} : { contradicts: record.contradicts },
  }
}

/** Project the page payload into its wire form. */
function wirePage(state: MemoryPageState): Record<string, unknown> {
  return {
    stats: state.stats,
    records: state.records.map(wireRecord),
    extractionAvailable: state.extractionAvailable,
    ...state.extractionDisabledReason === undefined ? {} : { extractionDisabledReason: state.extractionDisabledReason },
    ...state.extractionRoute === undefined ? {} : { extractionRoute: state.extractionRoute },
    ...state.defaultRoute === undefined ? {} : { defaultRoute: state.defaultRoute },
    ...state.availableProviders === undefined ? {} : { availableProviders: state.availableProviders },
  }
}

/**
 * Build the route handlers bound to one service.
 * @param service - the memory service.
 * @param options - optional request admission check.
 * @returns handlers keyed by method and pathname.
 */
export function memoryRoutes(
  service: MemoryService,
  options?: MemoryHttpOptions,
): ReadonlyMap<string, (req: IncomingMessage, res: ServerResponse) => Promise<void>> {
  const routes = new Map<string, (req: IncomingMessage, res: ServerResponse) => Promise<void>>()
  routes.set(`GET ${MEMORY_ROUTE_PREFIX}/state`, async (req, res) => {
    if (rejected(req, res, options)) return
    try {
      send(res, 200, wirePage(await service.page(PAGE_RECORD_LIMIT)))
    } catch (error: unknown) {
      send(res, 500, { error: errorMessage(error) })
    }
  })
  routes.set(`POST ${MEMORY_ROUTE_PREFIX}/search`, async (req, res) => {
    if (rejected(req, res, options) || !requireJsonContentType(req, res)) return
    try {
      const body = await readBody(req)
      const text = typeof body.text === 'string' ? body.text : ''
      const limit = typeof body.limit === 'number' ? body.limit : 50
      const workspace = typeof body.workspace === 'string' && body.workspace !== '' ? body.workspace : undefined
      const hits = await service.searchMemory({
        text,
        limit,
        includeSuperseded: body.includeHistorical === true,
        ...workspace === undefined ? {} : { workspace },
      })
      send(res, 200, { hits: hits.map(hit => ({ record: wireRecord(hit.record), score: hit.score, lexical: hit.lexical })) })
    } catch (error: unknown) {
      send(res, 400, { error: errorMessage(error) })
    }
  })
  routes.set(`POST ${MEMORY_ROUTE_PREFIX}/delete`, async (req, res) => {
    if (rejected(req, res, options) || !requireJsonContentType(req, res)) return
    try {
      const body = await readBody(req)
      if (typeof body.id !== 'string' || body.id === '') {
        send(res, 400, { error: 'id must be a non-empty string' })
        return
      }
      send(res, 200, { deleted: await service.deleteMemory(body.id) })
    } catch (error: unknown) {
      send(res, 400, { error: errorMessage(error) })
    }
  })
  routes.set(`POST ${MEMORY_ROUTE_PREFIX}/clear`, async (req, res) => {
    if (rejected(req, res, options) || !requireJsonContentType(req, res)) return
    try {
      const body = await readBody(req)
      const workspace = typeof body.workspace === 'string' && body.workspace !== '' ? body.workspace : undefined
      send(res, 200, { removed: await service.clearMemory(workspace) })
    } catch (error: unknown) {
      send(res, 400, { error: errorMessage(error) })
    }
  })
  routes.set(`POST ${MEMORY_ROUTE_PREFIX}/extract`, async (req, res) => {
    if (rejected(req, res, options) || !requireJsonContentType(req, res)) return
    try {
      const extraction = await service.extract()
      send(res, 200, { ...wirePage(await service.page(PAGE_RECORD_LIMIT)), extraction })
    } catch (error: unknown) {
      send(res, 500, { error: errorMessage(error) })
    }
  })
  routes.set(`POST ${MEMORY_ROUTE_PREFIX}/route`, async (req, res) => {
    if (rejected(req, res, options) || !requireJsonContentType(req, res)) return
    try {
      const body = await readBody(req)
      const provider = body.provider
      const model = body.model
      if (provider === undefined && model === undefined) {
        await service.setExtractionRoute(undefined)
      } else if (typeof provider !== 'string' || typeof model !== 'string' || provider.trim() === '' || model.trim() === '') {
        send(res, 400, { error: 'provider and model must be non-empty strings, or omit both to reset' })
        return
      } else {
        await service.setExtractionRoute({ provider, model })
      }
      send(res, 200, wirePage(await service.page(PAGE_RECORD_LIMIT)))
    } catch (error: unknown) {
      send(res, 400, { error: errorMessage(error) })
    }
  })
  return routes
}
