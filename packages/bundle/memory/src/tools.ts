/**
 * Model-facing memory tools: write one statement, search stored memory, and
 * forget one stored memory.
 *
 * The tools are registered once in the plugin scope, so every Agent sees them.
 * The calling Agent arrives on each execution, which is where the workspace and
 * Session that scope a write come from.
 * @module @deepseek-ai/dsh-memory/tools
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { MemoryService } from './service.ts'

/** Layers the tools accept from the model. */
const LAYERS = ['fact', 'note', 'schema', 'summary'] as const

/** Default hit count when the model omits one. */
const DEFAULT_SEARCH_LIMIT = 8

/** Largest hit count one call may request. */
const MAX_SEARCH_LIMIT = 20

/** Calling Agent share a tool execution carries, when the dispatcher has one. */
interface ExecutionAgent {
  readonly agent?: Agent
}

/**
 * Read the workspace and Session a tool call writes into.
 * @param exec - the tool execution context.
 * @returns the calling Agent's working directory and Session id, when it has them.
 */
function callerScope(exec: ExecutionAgent): { workspace?: string; sessionId?: string } {
  const agent = exec.agent
  if (agent === undefined) return {}
  return {
    ...agent.session.header.cwd === undefined ? {} : { workspace: agent.session.header.cwd },
    sessionId: agent.session.id,
  }
}

/** Reject calls originating from a subagent session. */
function assertRootCaller(exec: ExecutionAgent): void {
  if (exec.agent?.session.header.origin === 'subagent') {
    throw new Error('memory: memory tools are unavailable in subagent sessions')
  }
}

/**
 * Register the memory tools in the calling scope.
 * @param ctx - the scope registering the tools.
 * @param service - the memory service owning storage.
 * @returns the exact Cordis disposer.
 */
export function registerMemoryTools(ctx: Context, service: MemoryService): () => void {
  const disposers = [
    ctx.tools.register(defineTool({
      name: 'memory_write',
      description: 'Store one durable fact about the user or their environment that should persist across sessions. Call this when the user states a lasting preference, constraint, decision, or background fact.',
      parameters: {
        text: {
          type: 'string',
          required: true,
          description: 'One self-contained third-person statement, for example "The user prefers pnpm over npm for all repositories".',
        },
        tags: {
          type: 'array',
          items: { type: 'string' },
          description: 'One to three short topic words used for retrieval.',
        },
        layer: {
          type: 'string',
          enum: [...LAYERS],
          description: 'Tier to store the statement in; defaults to "note". Use "fact" for a durable fact and "summary" for a multi-event recap.',
        },
        importance: {
          type: 'number',
          description: 'Importance between 0 and 1; higher values rank earlier in later recalls.',
        },
        global: {
          type: 'boolean',
          description: 'Store the memory for every workspace instead of only the current one.',
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            id: { type: 'string', required: true },
            created: { type: 'boolean', required: true, description: 'False when an identical live memory already existed.' },
            layer: { type: 'string', required: true },
            text: { type: 'string', required: true },
          },
        },
        render: (_args, value) => [{
          type: 'text',
          text: value.created
            ? `Stored in memory as ${value.layer}: ${value.text}`
            : `Already in memory as ${value.layer}: ${value.text}`,
        }],
      },
      async execute(args, exec) {
        assertRootCaller(exec)
        if (args.importance !== undefined && (!Number.isFinite(args.importance) || args.importance < 0 || args.importance > 1)) {
          throw new Error('memory: importance must be a finite number between 0 and 1')
        }
        const scope = callerScope(exec)
        const written = await service.writeMemory({
          text: args.text,
          ...args.layer === undefined ? {} : { layer: args.layer },
          ...args.tags === undefined ? {} : { tags: args.tags },
          ...args.importance === undefined ? {} : { importance: args.importance },
          ...args.global === true ? { scope: 'global' as const } : {},
        }, { source: 'tool', ...scope })
        return {
          id: written.record.id,
          created: written.created,
          layer: written.record.layer,
          text: written.record.text,
        }
      },
    })),
    ctx.tools.register(defineTool({
      name: 'memory_search',
      description: 'Search long-term memory for statements relevant to a query. Use it before asking the user to repeat a preference, decision, or project detail.',
      parameters: {
        query: { type: 'string', required: true, description: 'What to look for, in natural language.' },
        limit: { type: 'integer', description: `Maximum hits to return, 1 to ${String(MAX_SEARCH_LIMIT)}. Defaults to ${String(DEFAULT_SEARCH_LIMIT)}.` },
        layers: {
          type: 'array',
          items: { type: 'string', enum: [...LAYERS] },
          description: 'Restrict the search to these tiers.',
        },
        includeHistorical: {
          type: 'boolean',
          description: 'Include memories a newer statement replaced.',
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            hits: {
              type: 'array',
              required: true,
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  id: { type: 'string', required: true },
                  text: { type: 'string', required: true },
                  layer: { type: 'string', required: true },
                  score: { type: 'number', required: true },
                  updatedAt: { type: 'number', required: true },
                },
              },
            },
          },
        },
        render: (_args, value) => [{
          type: 'text',
          text: value.hits.length === 0
            ? 'No matching memories.'
            : value.hits.map(hit => `- (${hit.layer}, ${hit.score.toFixed(2)}) ${hit.text}`).join('\n'),
        }],
        presentationMeta: (_args, value) => ({ count: value.hits.length }),
      },
      async execute(args, exec) {
        assertRootCaller(exec)
        const limit = Math.min(MAX_SEARCH_LIMIT, Math.max(1, Math.trunc(args.limit ?? DEFAULT_SEARCH_LIMIT)))
        const { workspace } = callerScope(exec)
        const hits = await service.searchMemory({
          text: args.query,
          limit,
          ...args.layers === undefined ? {} : { layers: args.layers },
          ...args.includeHistorical === true ? { includeSuperseded: true } : {},
          ...workspace === undefined ? {} : { workspace },
        })
        return {
          hits: hits.map(hit => ({
            id: hit.record.id,
            text: hit.record.text,
            layer: hit.record.layer,
            score: Number(hit.score.toFixed(4)),
            updatedAt: hit.record.updatedAt,
          })),
        }
      },
    })),
    ctx.tools.register(defineTool({
      name: 'memory_delete',
      description: 'Forget one stored memory by id. Use it only when the user asks to forget something or when a stored statement is wrong.',
      parameters: {
        id: { type: 'string', required: true, description: 'The memory id returned by memory_search or memory_write.' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            id: { type: 'string', required: true },
            deleted: { type: 'boolean', required: true },
          },
        },
        render: (_args, value) => [{
          type: 'text',
          text: value.deleted ? `Forgot memory ${value.id}.` : `No memory with id ${value.id}.`,
        }],
      },
      async execute(args, exec) {
        assertRootCaller(exec)
        const { workspace } = callerScope(exec)
        return { id: args.id, deleted: await service.deleteMemory(args.id, workspace) }
      },
    })),
  ]
  return () => { for (const dispose of disposers) dispose() }
}
