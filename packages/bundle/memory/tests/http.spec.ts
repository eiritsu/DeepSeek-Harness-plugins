import { mkdtemp, rm } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import SessionStore from '@deepseek-ai/dsh-session'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import { MEMORY_ROUTE_PREFIX, memoryRoutes } from '../src/http.ts'
import { MemoryService } from '../src/service.ts'

const roots: string[] = []
const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
})

/** One recorded response. */
interface Recorded {
  status: number
  headers: Record<string, string>
  body: string
}

/** Build a ServerResponse double that records what the route wrote. */
function response(): { res: ServerResponse; recorded: Recorded } {
  const recorded: Recorded = { status: 0, headers: {}, body: '' }
  const res = {
    headersSent: false,
    writeHead: (status: number, headers?: Record<string, string>) => {
      recorded.status = status
      recorded.headers = headers ?? {}
      return res
    },
    end: (body?: string) => { recorded.body = body ?? '' },
  } as unknown as ServerResponse
  return { res, recorded }
}

/** Build an IncomingMessage double over one JSON body. */
async function request(method: string, body?: unknown, contentType = 'application/json'): Promise<IncomingMessage> {
  const text = body === undefined ? '' : JSON.stringify(body)
  const chunks = text === '' ? [] : [Buffer.from(text, 'utf8')]
  return {
    method,
    headers: contentType === '' ? {} : { 'content-type': contentType },
    async *[Symbol.asyncIterator]() { for (const chunk of chunks) yield chunk },
  } as unknown as IncomingMessage
}

/** Mount a memory service over a fresh snapshot and locate one route. */
async function harness() {
  const root = await mkdtemp(join(tmpdir(), 'dsh-memory-http-'))
  roots.push(root)
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(SessionStore)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(SystemPrompt, {})
  await ctx.plugin(ToolRuntime)
  ctx.provide('llm', { stream: async function* (): AsyncGenerator { yield* [] } } as never)
  await ctx.plugin(MemoryService, { storageDir: join(root, 'memory') })
  const routes = memoryRoutes(ctx.memory)
  /** Invoke one route by its method and path key. */
  const call = async (path: string, body?: unknown, method = 'POST', contentType = 'application/json') => {
    const handler = routes.get(`${method} ${MEMORY_ROUTE_PREFIX}${path}`)
    if (handler === undefined) throw new Error(`unknown route ${path}`)
    const { res, recorded } = response()
    await handler(await request(method, body, contentType), res)
    return recorded
  }
  return { ctx, service: ctx.memory, routes, call }
}

describe('memoryRoutes', () => {
  it('serves the page state with counters and records', async () => {
    const { service, call } = await harness()
    await service.writeMemory({ text: 'The user prefers pnpm' }, { source: 'tool', workspace: '/work/a' })
    const recorded = await call('/state', undefined, 'GET')
    expect(recorded.status).toBe(200)
    const body = JSON.parse(recorded.body) as { stats: { records: number }; records: { text: string }[] }
    expect(body.stats.records).toBe(1)
    expect(body.records[0]?.text).toBe('The user prefers pnpm')
    expect(recorded.headers['content-type']).toContain('application/json')
    expect(recorded.headers['x-content-type-options']).toBe('nosniff')
  })

  it('searches and projects transcript fields only', async () => {
    const { service, call } = await harness()
    await service.writeMemory({ text: 'The user prefers pnpm for every repository' }, { source: 'tool', workspace: '/work/a' })
    const recorded = await call('/search', { text: 'pnpm', limit: 5 })
    const body = JSON.parse(recorded.body) as { hits: { record: Record<string, unknown>; score: number }[] }
    expect(body.hits).toHaveLength(1)
    expect(body.hits[0]?.record.embedding).toBeUndefined()
    expect(body.hits[0]?.score).toBeGreaterThan(0)
  })

  it('searches with the default limit when none is supplied', async () => {
    const { service, call } = await harness()
    await service.writeMemory({ text: 'The user prefers pnpm' }, { source: 'tool', workspace: '/work/a' })
    const recorded = await call('/search', {})
    expect((JSON.parse(recorded.body) as { hits: unknown[] }).hits).toHaveLength(1)
  })

  it('includes historical records on request', async () => {
    const { service, call } = await harness()
    const written = await service.writeMemory({ text: 'The user prefers npm' }, { source: 'tool', workspace: '/work/a' })
    const page = JSON.parse((await call('/state', undefined, 'GET')).body) as { records: { id: string }[] }
    expect(page.records[0]?.id).toBe(written.record.id)
    const recorded = await call('/search', { text: 'npm', includeHistorical: true, limit: 10 })
    expect((JSON.parse(recorded.body) as { hits: unknown[] }).hits).toHaveLength(1)
  })

  it('deletes one record', async () => {
    const { service, call } = await harness()
    const written = await service.writeMemory({ text: 'The user prefers pnpm' }, { source: 'tool', workspace: '/work/a' })
    const recorded = await call('/delete', { id: written.record.id })
    expect(JSON.parse(recorded.body)).toEqual({ deleted: true })
    expect(service.stats().records).toBe(0)
  })

  it('rejects a delete without an id', async () => {
    const { call } = await harness()
    const recorded = await call('/delete', {})
    expect(recorded.status).toBe(400)
    expect(JSON.parse(recorded.body)).toMatchObject({ error: 'id must be a non-empty string' })
  })

  it('rejects a delete with a non-string id', async () => {
    const { call } = await harness()
    expect((await call('/delete', { id: 7 })).status).toBe(400)
  })

  it('rejects a malformed JSON body', async () => {
    const { routes } = await harness()
    const handler = routes.get(`POST ${MEMORY_ROUTE_PREFIX}/delete`)
    const { res, recorded } = response()
    const bad = { method: 'POST', headers: { 'content-type': 'application/json' }, async *[Symbol.asyncIterator]() { yield Buffer.from('{', 'utf8') } } as unknown as IncomingMessage
    await handler?.(bad, res)
    expect(recorded.status).toBe(400)
  })

  it('rejects a body that is not an object', async () => {
    const { routes } = await harness()
    const handler = routes.get(`POST ${MEMORY_ROUTE_PREFIX}/delete`)
    const { res, recorded } = response()
    const array = { method: 'POST', headers: { 'content-type': 'application/json' }, async *[Symbol.asyncIterator]() { yield Buffer.from('[]', 'utf8') } } as unknown as IncomingMessage
    await handler?.(array, res)
    expect(recorded.status).toBe(400)
    expect(JSON.parse(recorded.body)).toMatchObject({ error: 'request body must be a JSON object' })
  })

  it('rejects a body above the size limit', async () => {
    const { routes } = await harness()
    const handler = routes.get(`POST ${MEMORY_ROUTE_PREFIX}/delete`)
    const { res, recorded } = response()
    const huge = { method: 'POST', headers: { 'content-type': 'application/json' }, async *[Symbol.asyncIterator]() { yield Buffer.alloc(17 * 1024, 0x20) } } as unknown as IncomingMessage
    await handler?.(huge, res)
    expect(recorded.status).toBe(400)
    expect(JSON.parse(recorded.body)).toMatchObject({ error: 'request body exceeds 16384 bytes' })
  })

  it('clears one workspace or everything', async () => {
    const { service, call } = await harness()
    await service.writeMemory({ text: 'first statement' }, { source: 'tool', workspace: '/work/a' })
    await service.writeMemory({ text: 'second statement' }, { source: 'tool', workspace: '/work/b' })
    expect(JSON.parse((await call('/clear', { workspace: '/work/a' })).body)).toEqual({ removed: 1 })
    expect(JSON.parse((await call('/clear', { workspace: '' })).body)).toEqual({ removed: 1 })
  })

  it('treats a non-string workspace as a full clear', async () => {
    const { service, call } = await harness()
    await service.writeMemory({ text: 'first statement' }, { source: 'tool', workspace: '/work/a' })
    expect(JSON.parse((await call('/clear', { workspace: 3 })).body)).toEqual({ removed: 1 })
  })

  it('reports the page and the dispatch outcome after an extraction request', async () => {
    const { call } = await harness()
    const recorded = await call('/extract', {})
    expect(recorded.status).toBe(200)
    expect(JSON.parse(recorded.body)).toMatchObject({
      stats: { records: 0 },
      extraction: { pending: 0, processed: 0, written: 0, skipped: 'no-pending' },
    })
  })

  it('rejects POST requests without application/json content-type', async () => {
    const { call } = await harness()
    const recorded = await call('/delete', { id: 'a' }, 'POST', 'text/plain')
    expect(recorded.status).toBe(415)
  })

  it('enforces the optional admission check and returns 500 on unexpected state errors', async () => {
    const { service } = await harness()
    await service.writeMemory({ text: 'The user prefers pnpm' }, { source: 'tool', workspace: '/work/a' })
    const guarded = memoryRoutes(service, { admit: () => 403 })
    const { res: resForbidden, recorded: recForbidden } = response()
    await guarded.get(`GET ${MEMORY_ROUTE_PREFIX}/state`)?.(await request('GET'), resForbidden)
    expect(recForbidden.status).toBe(403)

    const unauth = memoryRoutes(service, { admit: () => 401 })
    const { res: resUnauth, recorded: recUnauth } = response()
    await unauth.get(`POST ${MEMORY_ROUTE_PREFIX}/search`)?.(await request('POST', {}), resUnauth)
    expect(recUnauth.status).toBe(401)
    const clearUnauth = response()
    await unauth.get(`POST ${MEMORY_ROUTE_PREFIX}/clear`)?.(await request('POST', {}), clearUnauth.res)
    expect(clearUnauth.recorded.status).toBe(401)
    const extractUnauth = response()
    await unauth.get(`POST ${MEMORY_ROUTE_PREFIX}/extract`)?.(await request('POST', {}), extractUnauth.res)
    expect(extractUnauth.recorded.status).toBe(401)
    const routeUnauth = response()
    await unauth.get(`POST ${MEMORY_ROUTE_PREFIX}/route`)?.(await request('POST', {}), routeUnauth.res)
    expect(routeUnauth.recorded.status).toBe(401)

    const missingHeader = response()
    await memoryRoutes(service).get(`POST ${MEMORY_ROUTE_PREFIX}/delete`)?.(await request('POST', { id: 'a' }, ''), missingHeader.res)
    expect(missingHeader.recorded.status).toBe(415)

    const broken = memoryRoutes({
      page: async () => { throw new Error('boom') },
      searchMemory: async () => { throw 'search-err' },
      clearMemory: async () => { throw 'clear-err' },
      extract: async () => { throw 'extract-err' },
    } as never)
    const { res: resErr, recorded: recErr } = response()
    await broken.get(`GET ${MEMORY_ROUTE_PREFIX}/state`)?.(await request('GET'), resErr)
    expect(recErr.status).toBe(500)
    expect(JSON.parse(recErr.body)).toEqual({ error: 'boom' })

    const searchErr = response()
    await broken.get(`POST ${MEMORY_ROUTE_PREFIX}/search`)?.(await request('POST', {}), searchErr.res)
    expect(searchErr.recorded.status).toBe(400)
    const clearErr = response()
    await broken.get(`POST ${MEMORY_ROUTE_PREFIX}/clear`)?.(await request('POST', {}), clearErr.res)
    expect(clearErr.recorded.status).toBe(400)
    const extractErr = response()
    await broken.get(`POST ${MEMORY_ROUTE_PREFIX}/extract`)?.(await request('POST', {}), extractErr.res)
    expect(extractErr.recorded.status).toBe(500)

    // Exercise wireRecord with validUntil, supersededBy, contradicts and wirePage with all optional metadata.
    const store = (service as unknown as { store: { putRecord(r: unknown): Promise<void> } }).store
    await store.putRecord({
      id: 'sup-old',
      layer: 'fact',
      text: 'Old fact',
      createdAt: 1,
      updatedAt: 2,
      importance: 0.5,
      confidence: 1,
      scope: 'global',
      source: 'session',
      tags: [],
      validFrom: 1,
      validUntil: 3,
      supersededBy: 'sup-new',
      contradicts: 'sup-earlier',
    })
    const stateHandler = memoryRoutes({
      page: async () => ({
        ...(await service.page()),
        extractionAvailable: false,
        extractionDisabledReason: 'disabled',
        extractionRoute: { provider: 'p', model: 'm' },
        defaultRoute: { provider: 'dp', model: 'dm' },
        availableProviders: [],
      }),
    } as never).get(`GET ${MEMORY_ROUTE_PREFIX}/state`)!
    const stateRes = response()
    await stateHandler(await request('GET'), stateRes.res)
    const stateBody = JSON.parse(stateRes.recorded.body) as {
      extractionDisabledReason?: string
      records: { supersededBy?: string }[]
    }
    expect(stateBody.extractionDisabledReason).toBe('disabled')
    expect(stateBody.records.some((r: { supersededBy?: string }) => r.supersededBy === 'sup-new')).toBe(true)

    const bareStateRes = response()
    await memoryRoutes({
      page: async () => ({
        stats: { records: 0, episodes: 0, byLayer: { fact: 0, note: 0, schema: 0, summary: 0 }, pendingEpisodes: 0 },
        records: [],
        extractionAvailable: false,
      }),
    } as never).get(`GET ${MEMORY_ROUTE_PREFIX}/state`)!(await request('GET'), bareStateRes.res)
    const bareBody = JSON.parse(bareStateRes.recorded.body) as { availableProviders?: unknown }
    expect(bareBody.availableProviders).toBeUndefined()
  })

  it('updates and resets the preferred extraction route via POST /route', async () => {
    const { service, call, routes } = await harness()
    const invalid = await call('/route', { provider: 'only-provider' })
    expect(invalid.status).toBe(400)

    const setRes = await call('/route', { provider: 'chiyun-platform', model: 'gemini-4-hydrogen' })
    expect(setRes.status).toBe(200)
    expect((JSON.parse(setRes.body) as { extractionRoute?: unknown }).extractionRoute)
      .toEqual({ provider: 'chiyun-platform', model: 'gemini-4-hydrogen' })
    expect(service.routeFor(undefined)).toEqual({ provider: 'chiyun-platform', model: 'gemini-4-hydrogen' })

    const resetRes = await call('/route', {})
    expect(resetRes.status).toBe(200)
    expect((JSON.parse(resetRes.body) as { extractionRoute?: unknown }).extractionRoute).toBeUndefined()

    const brokenHandler = memoryRoutes({
      setExtractionRoute: async () => { throw 'route-err' },
    } as never).get(`POST ${MEMORY_ROUTE_PREFIX}/route`)!
    const brokenRes = response()
    await brokenHandler(await request('POST', {}), brokenRes.res)
    expect(brokenRes.recorded.status).toBe(400)
    expect(routes.has(`POST ${MEMORY_ROUTE_PREFIX}/route`)).toBe(true)
  })

  it('filters search by workspace and handles empty bodies or error catches', async () => {
    const { service, routes } = await harness()
    await service.writeMemory({ text: 'The user prefers pnpm' }, { source: 'tool', workspace: '/work/a' })
    await service.writeMemory({ text: 'The user prefers pnpm' }, { source: 'tool', workspace: '/work/b' })
    const searchHandler = routes.get(`POST ${MEMORY_ROUTE_PREFIX}/search`)!
    const { res, recorded } = response()
    await searchHandler(await request('POST', { text: 'pnpm', workspace: '/work/a' }), res)
    expect((JSON.parse(recorded.body) as { hits: unknown[] }).hits).toHaveLength(1)

    const badSearch = await request('POST')
    const emptyRes = response()
    await searchHandler(badSearch, emptyRes.res)
    expect(emptyRes.recorded.status).toBe(200)
  })
})
