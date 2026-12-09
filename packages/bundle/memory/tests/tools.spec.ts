import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import SessionStore, { SessionId } from '@deepseek-ai/dsh-session'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { MemoryService } from '../src/service.ts'
import { registerMemoryTools } from '../src/tools.ts'
import type { MemoryRecord } from '../src/types.ts'

const roots: string[] = []
const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
})

/** Mount the service and register the tools for a Session-scoped Agent. */
async function harness() {
  const root = await mkdtemp(join(tmpdir(), 'dsh-memory-tools-'))
  roots.push(root)
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(SessionStore)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(SystemPrompt, {})
  await ctx.plugin(ToolRuntime)
  ctx.provide('llm', { stream: async function* (): AsyncGenerator { yield* [] } } as never)
  // This harness owns the only tool registration, so the service mounts without one.
  await ctx.plugin(MemoryService, { storageDir: join(root, 'memory'), toolsEnabled: false })
  const session = ctx.sessions.create(SessionId('tools-session'), { meta: { cwd: '/work/a' } })
  const agent = { session } as unknown as Agent
  const tools = ctx.inject(['tools'], scope => registerMemoryTools(scope, ctx.memory))
  return { ctx, service: ctx.memory, agent, session, tools }
}

/** Read one registered tool definition. */
function tool(ctx: Context, name: string): ToolDefinition {
  const definition = ctx.tools.get(name)
  if (definition === undefined) throw new Error(`tool ${name} is not registered`)
  return definition
}

/**
 * Invoke one tool through its own definition, bypassing policy.
 * @param ctx - context owning the tool registry.
 * @param name - registered tool name.
 * @param args - model arguments.
 * @param agent - calling Agent, when the case needs a workspace.
 * @returns the canonical tool value.
 */
async function run(ctx: Context, name: string, args: Record<string, unknown>, agent?: Agent): Promise<unknown> {
  const definition = tool(ctx, name)
  return definition.execute(args, {
    callId: 'call-1',
    name,
    arguments: args,
    signal: new AbortController().signal,
    ...agent === undefined ? {} : { agent },
  } as never)
}

describe('memory tool registration', () => {
  it('registers the three memory tools', async () => {
    const { ctx } = await harness()
    expect(ctx.tools.get('memory_write')).toBeDefined()
    expect(ctx.tools.get('memory_search')).toBeDefined()
    expect(ctx.tools.get('memory_delete')).toBeDefined()
  })

  it('removes the tools when the registration is disposed', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(SessionStore)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(SystemPrompt, {})
    await ctx.plugin(ToolRuntime)
    const root = await mkdtemp(join(tmpdir(), 'dsh-memory-tools-dispose-'))
    roots.push(root)
    ctx.provide('llm', { stream: async function* (): AsyncGenerator { yield* [] } } as never)
    // This case owns the only tool registration, so the service mounts without one.
    await ctx.plugin(MemoryService, { storageDir: join(root, 'memory'), toolsEnabled: false })
    const tools = ctx.inject(['tools'], scope => registerMemoryTools(scope, ctx.memory))
    await tools
    expect(ctx.tools.get('memory_write')).toBeDefined()
    await tools.dispose()
    expect(ctx.tools.get('memory_write')).toBeUndefined()
  })
})

describe('memory_write', () => {
  it('stores a statement in the workspace the Session runs in', async () => {
    const { ctx, service, agent } = await harness()
    const value = await run(ctx, 'memory_write', { text: 'The user prefers pnpm', tags: ['tooling'] }, agent) as { id: string; created: boolean; layer: string }
    expect(value.created).toBe(true)
    expect(value.layer).toBe('note')
    const records = service['store' as never] as unknown as { allRecords(): readonly MemoryRecord[] }
    expect(records.allRecords()[0]?.workspace).toBe('/work/a')
    expect(records.allRecords()[0]?.source).toBe('tool')
  })

  it('reports an existing statement as not created', async () => {
    const { ctx } = await harness()
    await run(ctx, 'memory_write', { text: 'The user prefers pnpm' })
    const value = await run(ctx, 'memory_write', { text: 'The user prefers pnpm' }) as { created: boolean }
    expect(value.created).toBe(false)
  })

  it('honours an explicit layer, importance, and global scope', async () => {
    const { ctx, service } = await harness()
    const value = await run(ctx, 'memory_write', {
      text: 'The user writes TypeScript', layer: 'fact', importance: 0.9, global: true,
    }) as { id: string }
    const page = await service.page()
    const record = page.records.find(entry => entry.id === value.id)
    expect(record?.layer).toBe('fact')
    expect(record?.importance).toBe(0.9)
    expect(record?.scope).toBe('global')
  })

  it('renders a stored confirmation', async () => {
    const { ctx } = await harness()
    const definition = tool(ctx, 'memory_write')
    const value = await run(ctx, 'memory_write', { text: 'The user prefers pnpm' }) as { id: string; created: boolean; layer: string; text: string }
    expect(definition.output.render({}, value)).toEqual([{ type: 'text', text: 'Stored in memory as note: The user prefers pnpm' }])
  })

  it('renders an existing-memory notice', async () => {
    const { ctx } = await harness()
    const definition = tool(ctx, 'memory_write')
    expect(definition.output.render({}, { id: 'a', created: false, layer: 'note', text: 'x' }))
      .toEqual([{ type: 'text', text: 'Already in memory as note: x' }])
  })
})

describe('memory_search', () => {
  it('finds a stored statement', async () => {
    const { ctx, agent } = await harness()
    await run(ctx, 'memory_write', { text: 'The user prefers pnpm for every repository' }, agent)
    const value = await run(ctx, 'memory_search', { query: 'pnpm' }) as { hits: { text: string; layer: string; score: number; updatedAt: number }[] }
    expect(value.hits).toHaveLength(1)
    expect(value.hits[0]?.text).toBe('The user prefers pnpm for every repository')
  })

  it('clamps the requested limit', async () => {
    const { ctx, agent } = await harness()
    for (let index = 0; index < 3; index += 1) await run(ctx, 'memory_write', { text: `pnpm statement ${String(index)}` }, agent)
    const value = await run(ctx, 'memory_search', { query: 'pnpm', limit: 1 }) as { hits: unknown[] }
    expect(value.hits).toHaveLength(1)
  })

  it('uses the default limit when none is supplied', async () => {
    const { ctx } = await harness()
    await run(ctx, 'memory_write', { text: 'The user prefers pnpm' })
    const value = await run(ctx, 'memory_search', { query: 'pnpm' }) as { hits: unknown[] }
    expect(value.hits).toHaveLength(1)
  })

  it('filters by layer', async () => {
    const { ctx, agent } = await harness()
    await run(ctx, 'memory_write', { text: 'The user prefers pnpm', layer: 'fact' }, agent)
    await run(ctx, 'memory_write', { text: 'The user prefers pnpm daily', layer: 'note' }, agent)
    const value = await run(ctx, 'memory_search', { query: 'pnpm', layers: ['fact'] }, agent) as { hits: { layer: string }[] }
    expect(value.hits.map(hit => hit.layer)).toEqual(['fact'])
    const withHistory = await run(ctx, 'memory_search', { query: 'pnpm', includeHistorical: true }, agent) as { hits: unknown[] }
    expect(withHistory.hits).toHaveLength(2)
  })

  it('renders an empty result and a populated result', async () => {
    const { ctx } = await harness()
    const definition = tool(ctx, 'memory_search')
    expect(definition.output.render({}, { hits: [] })).toEqual([{ type: 'text', text: 'No matching memories.' }])
    expect(definition.output.render({}, { hits: [{ id: 'a', text: 'x', layer: 'fact', score: 0.5, updatedAt: 0 }] }))
      .toEqual([{ type: 'text', text: '- (fact, 0.50) x' }])
  })

  it('projects a card count', async () => {
    const { ctx } = await harness()
    const definition = tool(ctx, 'memory_search')
    expect(definition.output.presentationMeta?.({}, { hits: [1, 2] })).toEqual({ count: 2 })
  })
})

describe('memory_delete', () => {
  it('forgets a stored statement', async () => {
    const { ctx, service } = await harness()
    const written = await run(ctx, 'memory_write', { text: 'The user prefers pnpm' }) as { id: string }
    const value = await run(ctx, 'memory_delete', { id: written.id }) as { deleted: boolean }
    expect(value.deleted).toBe(true)
    expect(service.stats().records).toBe(0)
  })

  it('reports a missing id', async () => {
    const { ctx } = await harness()
    expect(await run(ctx, 'memory_delete', { id: 'missing' })).toEqual({ id: 'missing', deleted: false })
  })

  it('renders both outcomes', async () => {
    const { ctx } = await harness()
    const definition = tool(ctx, 'memory_delete')
    expect(definition.output.render({}, { id: 'a', deleted: true })).toEqual([{ type: 'text', text: 'Forgot memory a.' }])
    expect(definition.output.render({}, { id: 'a', deleted: false })).toEqual([{ type: 'text', text: 'No memory with id a.' }])
  })
})

describe('memory tool schemas', () => {
  it('declares a required statement and an optional layer', async () => {
    const { ctx } = await harness()
    const schema = tool(ctx, 'memory_write').parameters as { properties: Record<string, unknown>; required: string[] }
    expect(schema.required).toContain('text')
    expect(schema.properties.layer).toMatchObject({ enum: ['fact', 'note', 'schema', 'summary'] })
  })

  it('declares a required search query', async () => {
    const { ctx } = await harness()
    const schema = tool(ctx, 'memory_search').parameters as { required: string[] }
    expect(schema.required).toContain('query')
  })

  it('rejects tool execution from a subagent and validates importance / cross-workspace deletion', async () => {
    const { ctx, service } = await harness()
    const subSession = ctx.sessions.create(SessionId('sub-tools'), { meta: { cwd: '/work/a', origin: 'subagent' } })
    const subAgent = { session: subSession } as unknown as Agent
    await expect(run(ctx, 'memory_write', { text: 'forbidden' }, subAgent)).rejects.toThrow(/subagent/)
    await expect(run(ctx, 'memory_search', { query: 'forbidden' }, subAgent)).rejects.toThrow(/subagent/)
    await expect(run(ctx, 'memory_delete', { id: 'x' }, subAgent)).rejects.toThrow(/subagent/)

    await expect(run(ctx, 'memory_write', { text: 'bad importance', importance: 2 })).rejects.toThrow(/importance/)

    const other = await service.writeMemory({ text: 'other workspace fact' }, { source: 'tool', workspace: '/work/b' })
    const sessionA = ctx.sessions.create(SessionId('root-a'), { meta: { cwd: '/work/a' } })
    const agentA = { session: sessionA } as unknown as Agent
    await expect(run(ctx, 'memory_delete', { id: other.record.id }, agentA)).rejects.toThrow(/another workspace/)

    const noCwdSession = ctx.sessions.create(SessionId('root-nocwd'))
    const noCwdAgent = { session: noCwdSession } as unknown as Agent
    const globalFromNoCwd = await run(ctx, 'memory_write', { text: 'Global without cwd' }, noCwdAgent) as { id: string }
    expect(globalFromNoCwd.id).toBeTypeOf('string')
  })
})
