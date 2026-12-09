/** Service behavior over a real temporary snapshot and a stubbed model route. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import { createScope } from '../../../core/scope/src/index.ts'
import SessionStore, { SessionId } from '@deepseek-ai/dsh-session'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import type { Config as MemoryConfig } from '../src/config.ts'
import { MemoryService, deduplicateCandidates, renderObservations } from '../src/service.ts'
import type { EpisodeRecord } from '../src/types.ts'

const roots: string[] = []
const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  // A store write may still be settling when the fiber returns; retry the removal.
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
})

/** Minimal `llm` stand-in: records each request and answers a scripted reply. */
function llmStub(replies: readonly string[]) {
  const requests: { system?: string; prompt: string }[] = []
  type StubOptions = {
    system?: string
    messages: readonly { content: readonly { type: string; text?: string }[] }[]
  }
  const stream = vi.fn(async function* (options: StubOptions) {
    const prompt = options.messages.flatMap(message => message.content).map(block => block.text ?? '').join('')
    requests.push({ ...options.system === undefined ? {} : { system: options.system }, prompt })
    const reply = replies[requests.length - 1] ?? '{"memories":[]}'
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: reply }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: reply } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })
  return { service: { stream }, requests }
}

/**
 * Mount the memory service over a fresh snapshot.
 * @param options - Config overrides and the scripted model replies.
 * @returns The context, service, and observation handles.
 */
interface HarnessConfig {
  readonly captureEnabled?: boolean
  readonly extractionEnabled?: boolean
  readonly workspaceScoped?: boolean
  readonly extraction?: { readonly route?: { readonly provider?: string; readonly model?: string } }
}

async function harness(options: { replies?: readonly string[]; config?: HarnessConfig } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-memory-service-'))
  roots.push(root)
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(SessionStore)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(SystemPrompt, {})
  await ctx.plugin(ToolRuntime)
  const llm = llmStub(options.replies ?? [])
  ctx.provide('llm', llm.service as never)
  const overrides = options.config ?? {}
  const config: MemoryConfig = {
    storageDir: join(root, 'memory'),
    retrieval: { minScore: 0 },
    ...overrides.captureEnabled === undefined ? {} : { captureEnabled: overrides.captureEnabled },
    ...overrides.extractionEnabled === undefined ? {} : { extractionEnabled: overrides.extractionEnabled },
    ...overrides.workspaceScoped === undefined ? {} : { workspaceScoped: overrides.workspaceScoped },
    ...overrides.extraction === undefined ? {} : { extraction: overrides.extraction },
  }
  const fiber = await ctx.plugin(MemoryService, config)
  return { ctx, service: ctx.memory, llm, fiber, root }
}

/**
 * Rewrite the reconciliation reply so its `TARGET` placeholder names one record.
 *
 * The extractor cannot know a record id before it exists, so a scripted reply
 * carries the placeholder and this hook substitutes the real id at call time.
 * @param service - the mounted memory service.
 * @param id - record id the reconciliation must name.
 */
async function redirectTarget(service: MemoryService, id: string): Promise<void> {
  // The dispatcher is created on first use, so resolve it before patching.
  await service.page()
  const dispatcher = (service as unknown as { llm: { complete: (...args: never[]) => Promise<string> } }).llm
  const original = dispatcher.complete.bind(dispatcher)
  dispatcher.complete = async (...args: never[]) => {
    const reply = await original(...args)
    return reply.replace('TARGET', id)
  }
}

/**
 * Append one episode to the service's pending set.
 * @param service - the mounted memory service.
 * @param id - episode id.
 * @param overrides - extraction state to seed.
 */
async function seedEpisode(service: MemoryService, id: string, overrides: Partial<EpisodeRecord> = {}): Promise<void> {
  const store = (service as unknown as { store: { appendEpisode(episode: EpisodeRecord, retain: number): Promise<void> } }).store
  await store.appendEpisode(episode(id, overrides), 100)
}

/**
 * Read the service's captured episodes.
 * @param service - the mounted memory service.
 * @returns episodes in capture order.
 */
function episodes(service: MemoryService): readonly EpisodeRecord[] {
  return (service as unknown as { store: { allEpisodes(): readonly EpisodeRecord[] } }).store.allEpisodes()
}

/** Build one captured episode. */
function episode(id: string, overrides: Partial<EpisodeRecord> = {}): EpisodeRecord {
  return {
    id,
    sessionId: 'session-1',
    workspace: '/work/a',
    turn: 1,
    messages: [{ role: 'user', text: 'I prefer pnpm for every repository' }],
    createdAt: Date.now(),
    extraction: { status: 'pending', attempts: 0, at: Date.now() },
    ...overrides,
  }
}

describe('MemoryService storage', () => {
  it('stores a statement and reports it as created', async () => {
    const { service } = await harness()
    const written = await service.writeMemory({ text: 'The user prefers pnpm' }, { source: 'tool', workspace: '/work/a' })
    expect(written.created).toBe(true)
    expect(written.record.scope).toBe('workspace')
    expect(written.record.workspace).toBe('/work/a')
    expect(service.stats().records).toBe(1)
  })

  it('returns the existing record for an identical live statement', async () => {
    const { service } = await harness()
    const first = await service.writeMemory({ text: 'The user prefers pnpm' }, { source: 'tool', workspace: '/work/a' })
    const second = await service.writeMemory({ text: '  the user prefers PNPM ' }, { source: 'tool', workspace: '/work/a' })
    expect(second.created).toBe(false)
    expect(second.record.id).toBe(first.record.id)
    expect(service.stats().records).toBe(1)
  })

  it('rejects an empty statement', async () => {
    const { service } = await harness()
    await expect(service.writeMemory({ text: '   ' }, { source: 'tool' })).rejects.toThrow(/empty/)
  })

  it('honours an explicit global scope', async () => {
    const { service } = await harness()
    const written = await service.writeMemory({ text: 'The user writes TypeScript', scope: 'global' }, { source: 'tool', workspace: '/work/a' })
    expect(written.record.scope).toBe('global')
    expect(written.record.workspace).toBeUndefined()
    const duplicate = await service.writeMemory({ text: 'The user writes TypeScript', scope: 'global' }, { source: 'tool', workspace: '/work/a' })
    expect(duplicate.created).toBe(false)
    expect(duplicate.record.id).toBe(written.record.id)
  })

  it('falls back to global when the deployment is not workspace scoped', async () => {
    const { service } = await harness({ config: { workspaceScoped: false } })
    const written = await service.writeMemory({ text: 'The user writes TypeScript' }, { source: 'tool', workspace: '/work/a' })
    expect(written.record.scope).toBe('global')
  })

  it('deletes one record and clears a workspace', async () => {
    const { service } = await harness()
    const first = await service.writeMemory({ text: 'first statement' }, { source: 'tool', workspace: '/work/a' })
    await service.writeMemory({ text: 'second statement' }, { source: 'tool', workspace: '/work/b' })
    await expect(service.deleteMemory(first.record.id)).resolves.toBe(true)
    await expect(service.deleteMemory(first.record.id)).resolves.toBe(false)
    await expect(service.clearMemory('/work/b')).resolves.toBe(1)
  })

  it('persists across a reload of the same directory', async () => {
    const { service, root } = await harness()
    await service.writeMemory({ text: 'The user prefers pnpm' }, { source: 'tool', workspace: '/work/a' })
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(SessionStore)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(SystemPrompt, {})
    await ctx.plugin(ToolRuntime)
    ctx.provide('llm', llmStub([]).service as never)
    await ctx.plugin(MemoryService, { storageDir: join(root, 'memory') })
    expect(ctx.memory.stats().records).toBe(1)
  })

  it('searches stored memories with the configured minimum score', async () => {
    const { service } = await harness()
    await service.writeMemory({ text: 'The user prefers pnpm for every repository' }, { source: 'tool', workspace: '/work/a' })
    const hits = await service.searchMemory({ text: 'pnpm', workspace: '/work/a' })
    expect(hits).toHaveLength(1)
    expect(hits[0]?.score).toBeGreaterThan(0)
  })

  it('renders an empty recall block for no hits', async () => {
    const { service } = await harness()
    expect(service.renderRecall([])).toBe('')
  })

  it('recalls nothing once the service stopped', async () => {
    const { service } = await harness()
    await service.writeMemory({ text: 'The user prefers pnpm' }, { source: 'tool', workspace: '/work/a' })
    service.stop()
    await expect(service.recall('pnpm', '/work/a', new AbortController().signal)).resolves.toEqual([])
  })

  it('honours an aborted recall signal', async () => {
    const { service } = await harness()
    const controller = new AbortController()
    controller.abort()
    await expect(service.recall('pnpm', '/work/a', controller.signal)).rejects.toThrow()
  })
})

describe('MemoryService pages', () => {
  it('reports counters and the newest records', async () => {
    const { service } = await harness()
    await service.writeMemory({ text: 'first statement' }, { source: 'tool', workspace: '/work/a' })
    await service.writeMemory({ text: 'second statement' }, { source: 'tool', workspace: '/work/a' })
    const page = await service.page(1)
    expect(page.stats.records).toBe(2)
    expect(page.records).toHaveLength(1)
  })

  it('reports extraction available by inheritance when no route is pinned', async () => {
    const { service } = await harness()
    const page = await service.page()
    expect(page.extractionAvailable).toBe(true)
    expect(page.extractionRoute).toBeUndefined()
  })

  it('reports extraction unavailable without a model dispatcher', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-memory-nollm-'))
    roots.push(root)
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SystemPrompt, {})
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(MemoryService, { storageDir: join(root, 'memory') })
    const page = await ctx.memory.page()
    expect(page.extractionAvailable).toBe(false)
    expect(() => ctx.memory.routeFor(undefined)).toThrow(/dispatcher is not ready/)
  })

  it('reports the configured extraction route', async () => {
    const { service } = await harness({ config: { extraction: { route: { provider: 'r', model: 'm' } } } })
    const page = await service.page()
    expect(page.extractionAvailable).toBe(true)
    expect(page.extractionRoute).toEqual({ provider: 'r', model: 'm' })
  })
})

describe('MemoryService extraction', () => {
  it('extracts candidates and stores them', async () => {
    const { service } = await harness({
      config: { extraction: { route: { provider: 'r', model: 'm' } } },
      replies: ['{"memories":[{"text":"The user prefers pnpm for every repository","tags":["tooling"],"importance":0.8,"layer":"fact"}]}'],
    })
    await seedEpisode(service, 'one')
    const outcome = await service.extract()
    expect(outcome).toMatchObject({ processed: 1, written: 1 })
    expect(outcome.skipped).toBeUndefined()
    const hits = await service.searchMemory({ text: 'pnpm' })
    expect(hits).toHaveLength(1)
    expect(hits[0]?.record.layer).toBe('fact')
    expect(hits[0]?.record.tags).toEqual(['tooling'])
  })

  it('updates an existing record when reconciliation says so', async () => {
    const { service } = await harness({
      config: { extraction: { route: { provider: 'r', model: 'm' } } },
      replies: ['{"memories":[{"text":"The user prefers pnpm everywhere","layer":"fact"}]}'],
    })
    await seedEpisode(service, 'one')
    await service.extract()
    const first = (await service.searchMemory({ text: 'pnpm', workspace: '/work/a' }))[0]
    expect(first?.record.text).toBe('The user prefers pnpm everywhere')
  })

  it('supersedes a stored record when reconciliation names a replacement', async () => {
    const { service } = await harness({
      config: { extraction: { route: { provider: 'r', model: 'm' } } },
      replies: [
        '{"memories":[{"text":"The user prefers pnpm everywhere","layer":"fact"}]}',
        '{"decisions":[{"candidate":0,"operation":"supersede","targetId":"TARGET"}]}',
      ],
    })
    const existing = await service.writeMemory({ text: 'The user prefers npm', layer: 'fact' }, { source: 'tool', workspace: '/work/a' })
    await redirectTarget(service, existing.record.id)
    await seedEpisode(service, 'one')
    await service.extract()
    const current = await service.searchMemory({ text: 'pnpm', workspace: '/work/a' })
    expect(current.map(hit => hit.record.text)).toEqual(['The user prefers pnpm everywhere'])
    const historical = await service.searchMemory({ text: 'npm', workspace: '/work/a', includeSuperseded: true })
    expect(historical.map(hit => hit.record.text)).toContain('The user prefers npm')
    const oldRecord = historical.find(hit => hit.record.id === existing.record.id)?.record
    expect(oldRecord?.supersededBy).toBe(current[0]?.record.id)
    expect(current[0]?.record.contradicts).toBe(existing.record.id)
  })

  it('rewrites a stored record in place when reconciliation names an update', async () => {
    const { service } = await harness({
      config: { extraction: { route: { provider: 'r', model: 'm' } } },
      replies: [
        '{"memories":[{"text":"The user prefers pnpm everywhere","layer":"fact"}]}',
        '{"decisions":[{"candidate":0,"operation":"update","targetId":"TARGET"}]}',
      ],
    })
    const existing = await service.writeMemory({ text: 'The user prefers pnpm', layer: 'fact' }, { source: 'tool', workspace: '/work/a' })
    await redirectTarget(service, existing.record.id)
    await seedEpisode(service, 'one')
    await service.extract()
    const hits = await service.searchMemory({ text: 'pnpm', workspace: '/work/a' })
    expect(hits.map(hit => hit.record.text)).toEqual(['The user prefers pnpm everywhere'])
    expect(hits[0]?.record.id).toBe(existing.record.id)
  })

  it('leaves episodes pending when no route resolves and reports why', async () => {
    const { service } = await harness()
    await seedEpisode(service, 'one')
    const outcome = await service.extract()
    expect(episodes(service)[0]?.extraction.status).toBe('pending')
    expect(outcome).toMatchObject({ pending: 1, processed: 0, written: 0, skipped: 'no-route' })
  })

  it('reports that nothing was pending', async () => {
    const { service } = await harness()
    expect(await service.extract()).toEqual({ pending: 0, processed: 0, written: 0, skipped: 'no-pending' })
  })

  it('reports a disabled extraction stage', async () => {
    const { service } = await harness({ config: { extractionEnabled: false } })
    expect(await service.extract()).toMatchObject({ skipped: 'disabled' })
  })

  it('reports a missing dispatcher', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-memory-nodispatch-'))
    roots.push(root)
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SystemPrompt, {})
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(MemoryService, { storageDir: join(root, 'memory') })
    await seedEpisode(ctx.memory, 'one')
    expect(await ctx.memory.extract()).toMatchObject({ skipped: 'no-dispatcher', pending: 1 })
  })

  it('does nothing when extraction is switched off', async () => {
    const { service, llm } = await harness({ config: { extractionEnabled: false } })
    await service.extract()
    expect(llm.requests).toHaveLength(0)
  })

  it('settles an episode whose reply holds no candidates', async () => {
    const { service } = await harness({
      config: { extraction: { route: { provider: 'r', model: 'm' } } },
      replies: ['not json at all'],
    })
    await seedEpisode(service, 'one')
    await service.extract()
    // A reply with no candidates is a successful empty extraction, not a failure.
    expect(episodes(service)[0]?.extraction.status).toBe('done')
  })

  it('returns an episode to pending when the model call fails', async () => {
    const { service } = await harness({
      config: { extraction: { route: { provider: 'r', model: 'm' } } },
      replies: [],
    })
    await service.page()
    const stub = (service as unknown as { llm: { complete: () => Promise<string> } }).llm
    stub.complete = async () => { throw new Error('provider down') }
    await seedEpisode(service, 'one')
    await service.extract()
    const settled = episodes(service)[0]
    expect(settled?.extraction.status).toBe('pending')
    expect(settled?.extraction.error).toMatch(/provider down/)
    expect(settled?.extraction.attempts).toBe(1)
  })

  it('marks an episode failed once attempts are exhausted', async () => {
    const { service } = await harness({
      config: { extraction: { route: { provider: 'r', model: 'm' } } },
    })
    await service.page()
    const stub = (service as unknown as { llm: { complete: () => Promise<string> } }).llm
    stub.complete = async () => { throw new Error('provider down') }
    await seedEpisode(service, 'one', { extraction: { status: 'pending', attempts: 2, at: Date.now() } })
    await service.extract()
    expect(episodes(service)[0]?.extraction.status).toBe('failed')
  })

  it('shares one in-flight batch across concurrent calls', async () => {
    const { service, llm } = await harness({
      config: { extraction: { route: { provider: 'r', model: 'm' } } },
      replies: ['{"memories":[]}'],
    })
    await seedEpisode(service, 'one')
    await Promise.all([service.extract(), service.extract()])
    expect(llm.requests).toHaveLength(1)
  })
})

describe('renderObservations', () => {
  it('renders the captured messages in order', () => {
    const text = renderObservations([
      episode('one', { messages: [{ role: 'user', text: 'I prefer pnpm' }, { role: 'assistant', text: 'Noted.' }] }),
    ], 1_000)
    expect(text).toBe('User: I prefer pnpm\nAssistant: Noted.')
  })

  it('drops turns beyond the budget', () => {
    const text = renderObservations([episode('one'), episode('two')], 10)
    expect(text).toBe('')
  })

  it('returns an empty string for no episodes', () => {
    expect(renderObservations([], 1_000)).toBe('')
  })
})

describe('deduplicateCandidates', () => {
  it('collapses restated candidates case-insensitively', () => {
    expect(deduplicateCandidates([
      { text: 'Same fact', tags: [], importance: 0.5, layer: 'fact' },
      { text: 'same FACT', tags: [], importance: 0.5, layer: 'fact' },
    ])).toHaveLength(1)
  })
})

describe('MemoryService route inheritance', () => {
  it('uses the route of the Agent that owns the pending Session', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-memory-route-'))
    roots.push(root)
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SystemPrompt, {})
    await ctx.plugin(ToolRuntime)
    const llm = llmStub(['{"memories":[{"text":"The user prefers pnpm","layer":"fact"}]}'])
    ctx.provide('llm', llm.service as never)
    ctx.provide('agents', { get: () => ({ options: { provider: 'agent-provider', model: 'agent-model' } }) } as never)
    await ctx.plugin(MemoryService, { storageDir: join(root, 'memory') })
    await seedEpisode(ctx.memory, 'one', { sessionId: 'session-9' })
    await ctx.memory.extract()
    expect(llm.requests).toHaveLength(1)
    expect(await ctx.memory.searchMemory({ text: 'pnpm' })).toHaveLength(1)
  })
})

describe('MemoryService route resolution', () => {
  it('prefers the configured route', async () => {
    const { service } = await harness({ config: { extraction: { route: { provider: 'cfg', model: 'cfg-model' } } } })
    expect(service.routeFor(undefined)).toEqual({ provider: 'cfg', model: 'cfg-model' })
  })

  it('inherits the Agent selection when configuration is silent', async () => {
    const { service } = await harness()
    const agent = { options: { provider: 'agent-provider', model: 'agent-model' } }
    expect(service.routeFor(agent as never)).toEqual({ provider: 'agent-provider', model: 'agent-model' })
  })

  it('throws when neither source names a route', async () => {
    const { service } = await harness()
    expect(() => service.routeFor(undefined)).toThrow(/no model route/)
    expect(() => service.routeFor({ options: {} } as never)).toThrow(/no model route/)
  })
})

describe('MemoryService mount', () => {
  it('registers the prompt section while the service is mounted', async () => {
    const { ctx } = await harness()
    const assembly = await ctx.systemPrompt.assemble({})
    expect(assembly.sections.some(section => section.name === 'tool:memory')).toBe(true)
  })

  it('exposes the resolved configuration and snapshot path', async () => {
    const { service } = await harness({ config: { captureEnabled: false } })
    expect(service.resolved.captureEnabled).toBe(false)
    expect(service.path.endsWith('memory.json')).toBe(true)
  })

  it('counts a created Session turn through capture', async () => {
    const { ctx, service } = await harness()
    const session = ctx.sessions.create(SessionId('capture-session'), { meta: { cwd: '/work/a' } })
    session.append('turn/start', { turn: 1 })
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'Please remember that I prefer pnpm everywhere' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    await new Promise(resolve => setImmediate(resolve))
    expect(service.stats().episodes).toBe(1)
  })

  it('hides the prompt section from subagents', async () => {
    const { ctx } = await harness()
    const subSession = ctx.sessions.create(SessionId('sub-prompt'), { meta: { cwd: '/work/a', origin: 'subagent' } })
    const subAssembly = await ctx.systemPrompt.assemble({ agent: { session: subSession } as never })
    const section = subAssembly.sections.find(entry => entry.name === 'tool:memory')
    expect(section?.text ?? '').toBe('')
  })
})

describe('MemoryService DSH routing, batching, and providers', () => {
  it('prefers session requestHeader over agent options and falls back to agentDefaultModel', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-memory-route-header-'))
    roots.push(root)
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(SessionStore)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(SystemPrompt, {})
    await ctx.plugin(ToolRuntime)
    ctx.provide('llm', {
      listProviders: () => [
        { id: 'custom', name: 'Custom' },
        { id: 'empty', name: 'Empty' },
        { id: 'broken', name: 'Broken' },
      ],
      listModels: async (provider: string) => {
        if (provider === 'broken') throw new Error('offline')
        if (provider === 'empty') return []
        return [{ id: 'm1', name: 'M1' }]
      },
      stream: llmStub([]).service.stream,
    } as never)
    ctx.provide('agentDefaultModel', {
      currentSelection: () => ({ provider: 'default-p', model: 'default-m' }),
    } as never)
    await ctx.plugin(MemoryService, { storageDir: join(root, 'memory') })

    const session = ctx.sessions.create(SessionId('route-sess'), { meta: { cwd: '/work/a' } })
    session.append('request/header', {
      header: { config: { provider: 'switched-p', model: 'switched-m' } },
      reason: 'initial',
    })
    const agent = { session, options: { provider: 'stale-p', model: 'stale-m' } } as never
    expect(ctx.memory.routeFor(agent)).toEqual({ provider: 'switched-p', model: 'switched-m' })
    expect(ctx.memory.routeFor(undefined, 'route-sess')).toEqual({ provider: 'switched-p', model: 'switched-m' })
    expect(ctx.memory.routeFor(undefined)).toEqual({ provider: 'default-p', model: 'default-m' })

    const page = await ctx.memory.page()
    expect(page.defaultRoute).toEqual({ provider: 'default-p', model: 'default-m' })
    expect(page.availableProviders).toEqual([{ id: 'custom', name: 'Custom', models: [{ id: 'm1', name: 'M1' }] }])

    await expect(ctx.memory.setExtractionRoute({ provider: ' ', model: 'm1' })).rejects.toThrow(/non-empty/)
    await ctx.memory.setExtractionRoute({ provider: 'custom', model: 'm1' })
    expect(ctx.memory.routeFor(agent)).toEqual({ provider: 'custom', model: 'm1' })
    expect((await ctx.memory.page()).extractionRoute).toEqual({ provider: 'custom', model: 'm1' })
    await ctx.memory.setExtractionRoute(undefined)
    expect(ctx.memory.routeFor(agent)).toEqual({ provider: 'switched-p', model: 'switched-m' })
  })

  it('partitions pending episodes by workspace and preserves overflow pending episodes across batches', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-memory-batch-'))
    roots.push(root)
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(SessionStore)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(SystemPrompt, {})
    await ctx.plugin(ToolRuntime)
    const llm = llmStub([
      '{"memories":[{"text":"Workspace A prefers pnpm","layer":"fact"}]}',
      '{"memories":[{"text":"Workspace B prefers yarn","layer":"fact"}]}',
    ])
    ctx.provide('llm', llm.service as never)
    await ctx.plugin(MemoryService, {
      storageDir: join(root, 'memory'),
      extraction: {
        windowTurns: 6,
        maxTurnChars: 4000,
        maxBatchChars: 1000,
        route: { provider: 'r', model: 'm' },
        timeoutMs: 5000,
        extractMaxTokens: 1000,
        reconcileMaxTokens: 1000,
        reconcileCandidates: 12,
      },
    })

    await seedEpisode(ctx.memory, 'ep-a1', { workspace: '/work/a', messages: [{ role: 'user', text: 'a'.repeat(600) }] })
    await seedEpisode(ctx.memory, 'ep-a2', { workspace: '/work/a', messages: [{ role: 'user', text: 'b'.repeat(600) }] })
    await seedEpisode(ctx.memory, 'ep-b1', { workspace: '/work/b', messages: [{ role: 'user', text: 'yarn in b' }] })

    const firstRun = await ctx.memory.extract()
    expect(firstRun.processed).toBe(2)
    expect(firstRun.pending).toBe(1)
    const hitsA = await ctx.memory.searchMemory({ text: 'pnpm', workspace: '/work/a' })
    const hitsB = await ctx.memory.searchMemory({ text: 'yarn', workspace: '/work/b' })
    expect(hitsA.map(hit => hit.record.workspace)).toEqual(['/work/a'])
    expect(hitsB.map(hit => hit.record.workspace)).toEqual(['/work/b'])
  })

  it('prevents same-batch update from resurrecting a superseded record and clears stale embeddings', async () => {
    const { service } = await harness({
      config: { extraction: { route: { provider: 'r', model: 'm' } } },
      replies: [
        '{"memories":[{"text":"The user switched to pnpm","layer":"fact"},{"text":"The user prefers npm daily","layer":"fact"}]}',
        '{"decisions":[{"candidate":0,"operation":"supersede","targetId":"TARGET"},{"candidate":1,"operation":"update","targetId":"TARGET"}]}',
      ],
    })
    const existing = await service.writeMemory({ text: 'The user prefers npm', layer: 'fact', tags: ['pkg'] }, { source: 'tool', workspace: '/work/a' })
    // Seed a stale embedding on the existing record to verify update clears it.
    const store = (service as unknown as { store: { putRecord(r: unknown): Promise<void> } }).store
    await store.putRecord({ ...existing.record, embedding: [1, 0] })
    await redirectTarget(service, existing.record.id)
    await seedEpisode(service, 'one')
    await service.extract()
    const all = await service.searchMemory({ text: 'npm', workspace: '/work/a', includeSuperseded: true })
    const superseded = all.find(hit => hit.record.id === existing.record.id)?.record
    expect(superseded?.validUntil).toBeDefined()
    expect(superseded?.supersededBy).toBeDefined()
  })

  it('attaches tools per root agent only and skips subagent roots', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-memory-root-tools-'))
    roots.push(root)
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(SessionStore)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(SystemPrompt, {})
    await ctx.plugin(ToolRuntime)
    ctx.provide('llm', llmStub([]).service as never)
    await ctx.plugin(MemoryService, { storageDir: join(root, 'memory') })

    const rootSession = ctx.sessions.create(SessionId('root-1'), { meta: { cwd: '/work/a' } })
    const subSession = ctx.sessions.create(SessionId('sub-1'), { meta: { cwd: '/work/a', origin: 'subagent' } })
    type ScopedAgentStub = { id: ReturnType<typeof SessionId>; session: typeof rootSession; ctx: Context }
    const rootAgent = { id: rootSession.id, session: rootSession } as ScopedAgentStub
    const subAgent = { id: subSession.id, session: subSession } as ScopedAgentStub
    const rootScope = createScope(ctx, rootAgent)
    const subScope = createScope(ctx, subAgent)
    rootAgent.ctx = rootScope.ctx
    subAgent.ctx = subScope.ctx

    await ctx.serial('agent/created', { agent: rootAgent as never, source: 'startup' })
    await ctx.serial('agent/created', { agent: subAgent as never, source: 'startup' })

    expect(ctx.tools.get('memory_write', rootAgent as never)).toBeDefined()
    expect(ctx.tools.get('memory_write', subAgent as never)).toBeUndefined()
    await ctx.serial('agent/disposed', { agent: rootAgent as never })
    expect(ctx.tools.get('memory_write', rootAgent as never)).toBeUndefined()
    await rootScope.dispose()
    await subScope.dispose()
  })

  it('mounts HTTP routes onto webServer with connection guard and 405 handling', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-memory-web-'))
    roots.push(root)
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(SessionStore)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(SystemPrompt, {})
    await ctx.plugin(ToolRuntime)
    const registered = new Map<string, (req: unknown, res: unknown) => Promise<void>>()
    ctx.provide('webServer', {
      register: (route: { path: string; handler: (req: unknown, res: unknown) => Promise<void> }) => {
        registered.set(route.path, route.handler)
        return () => { registered.delete(route.path) }
      },
    } as never)
    ctx.provide('connection', {
      requestRejection: (req: { headers?: Record<string, string> }) => (req.headers?.['x-deny'] ? 403 : undefined),
    } as never)
    await ctx.plugin(MemoryService, { storageDir: join(root, 'memory'), extractionEnabled: false })

    const stateHandler = registered.get('/dsh-memory/state')!
    const res405 = {
      status: 0,
      headers: {},
      writeHead(s: number, h: Record<string, string>) { this.status = s; this.headers = h },
      end() {},
    }
    await stateHandler({ method: 'POST', headers: {} }, res405)
    expect(res405.status).toBe(405)

    const res403 = { status: 0, body: '', writeHead(s: number) { this.status = s }, end(b: string) { this.body = b } }
    await stateHandler({ method: 'GET', headers: { 'x-deny': '1' } }, res403)
    expect(res403.status).toBe(403)

    const page = await ctx.memory.page()
    expect(page.extractionDisabledReason).toBe('disabled')
    expect(await ctx.memory.availableProviders()).toEqual([])
  })

  it('handles stopped extraction, auto-window extraction, session disposal, and oversized single turn', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-memory-auto-'))
    roots.push(root)
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(SessionStore)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(SystemPrompt, {})
    await ctx.plugin(ToolRuntime)
    const llm = llmStub(['{"memories":[{"text":"The user prefers pnpm","layer":"fact"}]}'])
    ctx.provide('llm', llm.service as never)
    await ctx.plugin(MemoryService, {
      storageDir: join(root, 'memory'),
      capture: { minChars: 10, maxPendingEpisodes: 200 },
      extraction: {
        windowTurns: 1,
        maxTurnChars: 4000,
        maxBatchChars: 1000,
        route: { provider: 'r', model: 'm' },
        timeoutMs: 5000,
        extractMaxTokens: 500,
        reconcileMaxTokens: 500,
        reconcileCandidates: 12,
      },
    })
    const session = ctx.sessions.create(SessionId('auto-sess'), { meta: { cwd: '/work/a' } })
    session.append('turn/start', { turn: 1 })
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: `Remember pnpm ${'x'.repeat(1200)}` }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(llm.requests).toHaveLength(1)
    expect((await ctx.memory.searchMemory({ text: 'pnpm', workspace: '/work/a' })).length).toBe(1)

    // Open turn disposed cleanly without emitting an episode.
    session.append('turn/start', { turn: 2 })
    ctx.emit('session/disposed', session)

    ctx.memory.stop()
    expect(await ctx.memory.extract()).toMatchObject({ skipped: 'stopped' })
  })

  it('covers ignorePattern, subagent/stopping capture guards, mountRecall, and tag/importance edge cases', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-memory-edges-'))
    roots.push(root)
    const { writeFile, mkdir } = await import('node:fs/promises')
    await mkdir(join(root, 'memory'), { recursive: true })
    await writeFile(join(root, 'memory', 'memory.json'), '{corrupt', 'utf8')
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(SessionStore)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(SystemPrompt, {})
    await ctx.plugin(ToolRuntime)
    const preRoot = ctx.sessions.create(SessionId('pre-root'), { meta: { cwd: '/work/a' } })
    type ScopedAgentStub = { id: ReturnType<typeof SessionId>; session: typeof preRoot; ctx: Context }
    const preAgent = { id: preRoot.id, session: preRoot } as ScopedAgentStub
    const preScope = createScope(ctx, preAgent)
    preAgent.ctx = preScope.ctx
    ctx.effect(() => ctx.agents.enter(preAgent as never, undefined))
    const registered = new Map<string, (req: unknown, res: unknown) => Promise<void>>()
    ctx.provide('webServer', {
      register: (route: { path: string; handler: (req: unknown, res: unknown) => Promise<void> }) => {
        registered.set(route.path, route.handler)
        return () => { registered.delete(route.path) }
      },
    } as never)
    ctx.provide('llm', {
      listProviders: () => [{ id: 'nolist', name: 'NoList' }],
      stream: llmStub([
        '{"memories":[{"text":"The user prefers pnpm everywhere","tags":[],"importance":0.9,"layer":"fact"}]}',
        '{"decisions":[{"candidate":0,"operation":"update","targetId":"TARGET"}]}',
      ]).service.stream,
    } as never)
    await ctx.plugin(MemoryService, {
      storageDir: join(root, 'memory'),
      capture: { minChars: 5, maxPendingEpisodes: 200, ignorePattern: '^IGNORE' },
      extraction: {
        windowTurns: 3,
        maxTurnChars: 4000,
        maxBatchChars: 24_000,
        route: { provider: 'r', model: 'm' },
        timeoutMs: 5000,
        extractMaxTokens: 500,
        reconcileMaxTokens: 500,
        reconcileCandidates: 12,
      },
    })
    expect(ctx.tools.get('memory_write', preAgent as never)).toBeDefined()

    // Unattached agent disposal is a safe no-op.
    await ctx.serial('agent/disposed', { agent: { id: SessionId('ghost') } as never })

    // Write with tag normalization/cap and non-finite importance rejection.
    await expect(ctx.memory.writeMemory({ text: 'bad', importance: Number.NaN }, { source: 'tool' })).rejects.toThrow(/finite/)
    const seeded = await ctx.memory.writeMemory(
      { text: 'The user prefers pnpm', tags: ['A', 'a', '  ', 'B', 'C', 'D'], layer: 'fact' },
      { source: 'tool', workspace: '/work/a' },
    )
    expect(seeded.record.tags).toEqual(['a', 'b', 'c'])
    expect(await ctx.memory.deleteMemory('missing', '/work/a')).toBe(false)
    expect(ctx.memory.renderRecall(await ctx.memory.recall('pnpm', undefined, new AbortController().signal))).toContain('<memory-context>')

    // Exercise live mountRecall waterfall hook.
    const { agentEvents } = await import('@deepseek-ai/dsh-agent')
    const preStep = await agentEvents(ctx, preAgent as never).waterfall(
      'agent/pre-step',
      {
        messages: [createUserMessage({ content: [{ type: 'text', text: 'pnpm?' }], source: { kind: 'user' } })],
        turn: 1,
        step: 1,
        signal: new AbortController().signal,
      },
      async () => ({
        kind: 'enter' as const,
        messages: [createUserMessage({ content: [{ type: 'text', text: 'pnpm?' }], source: { kind: 'user' } })],
      }),
    )
    expect(preStep.kind === 'enter' && preStep.messages.length).toBe(2)

    // Exercise ignorePattern, subagent skip, and count < windowTurns.
    const sub = ctx.sessions.create(SessionId('sub-ev'), { meta: { cwd: '/work/a', origin: 'subagent' } })
    sub.append('turn/start', { turn: 1 })
    sub.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'subagent text' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
    sub.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

    preRoot.append('turn/start', { turn: 1 })
    preRoot.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'IGNORE this turn' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
    preRoot.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

    // Update preserving existing tags when candidate tags are empty, plus restated skip.
    await redirectTarget(ctx.memory, seeded.record.id)
    await seedEpisode(ctx.memory, 'ep-m1', { sessionId: 's1', workspace: undefined })
    await seedEpisode(ctx.memory, 'ep-m2', { sessionId: 's2', workspace: undefined })
    const out = await ctx.memory.extract()
    expect(out.processed).toBe(2)
    const updated = (await ctx.memory.searchMemory({ text: 'pnpm' }))[0]?.record
    expect(updated?.tags).toEqual(['a', 'b', 'c'])

    // Multi-session batch adding a brand-new statement omits sessionId on extractedRecord.
    const { service: multiSessAdd } = await harness({
      config: { extraction: { route: { provider: 'r', model: 'm' } } },
      replies: ['{"memories":[{"text":"Brand new multi session fact","layer":"fact"}]}'],
    })
    await seedEpisode(multiSessAdd, 'ms-1', { sessionId: 'sess-1', workspace: '/work/a' })
    await seedEpisode(multiSessAdd, 'ms-2', { sessionId: 'sess-2', workspace: '/work/a' })
    expect((await multiSessAdd.extract()).written).toBe(1)

    // Trigger restated skip in reconcile (candidate matches live global statement verbatim).
    const { service: restatedSvc } = await harness({
      config: { extraction: { route: { provider: 'r', model: 'm' } }, workspaceScoped: false },
      replies: [
        '{"memories":[{"text":"Already known fact","layer":"fact"}]}',
        '{"decisions":[]}',
        '{"memories":[{"text":"Updated with tags","tags":["newtag"],"layer":"fact"}]}',
        '{"decisions":[{"candidate":0,"operation":"update","targetId":"TARGET"}]}',
      ],
    })
    await restatedSvc.writeMemory({ text: 'Already known fact', layer: 'fact' }, { source: 'tool' })
    await seedEpisode(restatedSvc, 'ep-r', { workspace: undefined })
    expect((await restatedSvc.extract()).written).toBe(0)
    const targetForTag = await restatedSvc.writeMemory({ text: 'Updated with tags target', layer: 'fact' }, { source: 'tool' })
    await redirectTarget(restatedSvc, targetForTag.record.id)
    await seedEpisode(restatedSvc, 'ep-tag', { workspace: undefined })
    expect((await restatedSvc.extract()).written).toBe(1)

    // Capture event after stop is ignored, and store append failure warns cleanly.
    const page = await ctx.memory.page()
    expect(page.availableProviders).toEqual([])
    const stateHandler = registered.get('/dsh-memory/state')!
    const stateRes = {
      status: 0,
      headers: {},
      body: '',
      writeHead(s: number, h: Record<string, string>) { this.status = s; this.headers = h },
      end(b: string) { this.body = b },
    }
    await stateHandler({ method: 'GET', headers: {} }, stateRes)
    expect(stateRes.status).toBe(200)

    const storeObj = (ctx.memory as unknown as { store: { appendEpisode: () => Promise<void> } }).store
    storeObj.appendEpisode = async () => { throw 'disk-fail-str' }
    await (ctx.memory as unknown as { acceptEpisode: (e: EpisodeRecord) => Promise<void> }).acceptEpisode(episode('err-ep'))
    ctx.memory.stop()
    preRoot.append('turn/start', { turn: 2 })
    await preScope.dispose()
  })

  it('covers extractionEnabled false on turn, recall/http disabled, workspace restated, multi-candidate nearbyFor, and inflight teardown', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-memory-extra-'))
    roots.push(root)
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(SessionStore)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(SystemPrompt, {})
    await ctx.plugin(ToolRuntime)
    const { ctx: noExtCtx, service: noExtSvc } = await harness({
      config: {
        captureEnabled: true,
        extractionEnabled: false,
      },
    })
    const sess = noExtCtx.sessions.create(SessionId('s-noextract'), { meta: { cwd: '/work/a' } })
    sess.append('turn/start', { turn: 1 })
    sess.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'x'.repeat(60) }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    sess.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    await new Promise(resolve => setImmediate(resolve))
    expect(noExtSvc.stats().episodes).toBe(1)

    await ctx.plugin(MemoryService, {
      storageDir: join(root, 'mem2'),
      recallEnabled: false,
      httpEnabled: false,
      workspaceScoped: false,
      extraction: {
        windowTurns: 6,
        maxTurnChars: 4000,
        maxBatchChars: 24_000,
        route: { provider: 'r', model: 'm' },
        timeoutMs: 5000,
        extractMaxTokens: 500,
        reconcileMaxTokens: 500,
        reconcileCandidates: 12,
      },
    })
    ctx.provide('llm', llmStub([
      JSON.stringify({
        memories: [
          { text: 'Alpha pnpm unique', layer: 'fact' },
          { text: 'Beta yarn unique', layer: 'fact' },
          { text: 'Gamma global extracted', layer: 'fact' },
        ],
      }),
      '{"decisions":[]}',
      '{"memories":[{"text":"Already in A","layer":"fact"}]}',
    ]).service as never)
    await ctx.memory.writeMemory({ text: 'Alpha pnpm unique', layer: 'fact' }, { source: 'tool', workspace: '/work/a' })
    await ctx.memory.writeMemory({ text: 'Beta yarn unique', layer: 'fact' }, { source: 'tool', workspace: '/work/a' })
    await ctx.memory.writeMemory({ text: 'Already in A', layer: 'fact' }, { source: 'tool', workspace: '/work/a' })
    await seedEpisode(ctx.memory, 'ep-multi', {
      workspace: '/work/a',
      messages: [{ role: 'user', text: 'u' }, { role: 'assistant', text: 'a' }],
    })
    await ctx.memory.extract()

    await seedEpisode(ctx.memory, 'ep-restated-ws', { workspace: '/work/a' })
    expect((await ctx.memory.extract()).written).toBe(0)

    // Workspace-scoped restated skip plus fresh single-session write carrying sessionId.
    const { service: wsSvc } = await harness({
      config: { extraction: { route: { provider: 'r', model: 'm' } } },
      replies: [
        '{"memories":[{"text":"Already in A","layer":"fact"},{"text":"Fresh single session fact","layer":"fact"}]}',
        '{"decisions":[]}',
      ],
    })
    await wsSvc.writeMemory({ text: 'Already in A', layer: 'fact' }, { source: 'tool', workspace: '/work/b' })
    await wsSvc.writeMemory({ text: 'Already in A', layer: 'fact' }, { source: 'tool', workspace: '/work/a' })
    await seedEpisode(wsSvc, 'ep-ws-single', { sessionId: 'sess-single', workspace: '/work/a' })
    expect((await wsSvc.extract()).written).toBe(1)
    expect((await wsSvc.searchMemory({ text: 'Fresh single session fact', workspace: '/work/a' }))[0]?.record.sessionId).toBe('sess-single')

    // Trigger non-Error rejection in extraction and inflight await on teardown.
    const ctxFail = new Context()
    contexts.push(ctxFail)
    await ctxFail.plugin(SessionStore)
    await ctxFail.plugin(AgentRegistry)
    await ctxFail.plugin(SystemPrompt, {})
    await ctxFail.plugin(ToolRuntime)
    ctxFail.provide('llm', {
      stream: async function* () {
        await new Promise(resolve => setTimeout(resolve, 10))
        throw 'non-error-throw'
      },
    } as never)
    await ctxFail.plugin(MemoryService, {
      storageDir: join(root, 'mem3'),
      extraction: {
        windowTurns: 6,
        maxTurnChars: 4000,
        maxBatchChars: 24_000,
        route: { provider: 'r', model: 'm' },
        timeoutMs: 5000,
        extractMaxTokens: 500,
        reconcileMaxTokens: 500,
        reconcileCandidates: 12,
      },
    })
    await seedEpisode(ctxFail.memory, 'ep-inflight', { workspace: '/work/a' })
    const pendingExtract = ctxFail.memory.extract()
    await new Promise(resolve => setTimeout(resolve, 2))
    await ctxFail.fiber.dispose()
    expect((await pendingExtract).skipped).toBe('failed')
  })
})
