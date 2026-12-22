/** Shared CUA tool execution, application consent, and object-runtime integration. */
import { join } from 'node:path'
import { Buffer } from 'node:buffer'
import { tmpdir } from 'node:os'
import { withFileLock } from '@deepseek-ai/dsh-atomic-write'
import type { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { admitEncodedImages } from '@deepseek-ai/dsh-attachment'
import type { ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { z } from 'zod'
import { ComputerUseProviderName } from './brand.ts'
import { NativeClient, NativeError, type NativeClientConfig, type NativeChannelFactory } from './native-client.ts'
import { CuaPermissionStore } from './permission-store.ts'
import { ApplicationAuthorizationResult, installCuaAccess } from './access.ts'
import type { CuaApplicationGrant, CuaApplicationId } from './access-types.ts'
import type { CuaAppHandle, CuaOperation } from './types.ts'
import { ApplicationIcon, AppResult, NativeScreenshotResult, Request, ScreenshotResult, StateResult, WindowsResult } from './protocol.ts'
import { CuaCoordinates } from './coordinates.ts'
import { createScope, type Scope } from '@deepseek-ai/dsh-scope'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type { PromptSection } from '@deepseek-ai/dsh-system-prompt'
import type { ToolDefinition, ToolExecution } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-subprocess'
import type {} from '@deepseek-ai/dsh-computer-use'
import type {} from '@deepseek-ai/dsh-ptc-runtime'
import type {} from '@deepseek-ai/cordis-plugin-loader'

export { CuaAccess } from './access.ts'

/** Native executable and per-operation resource bounds. */
export interface CuaConfig {
  /** Register tools for Agents using this preset; defaults to ptc. False enables global registration. */
  agentPreset: string | false
  /** Legacy grants imported once into profile-scoped storage; later edits are ignored. */
  allowedApps: Array<Omit<CuaApplicationGrant, 'id'> & {
    /** Unbranded digest at the profile configuration boundary; admitted by the Config schema. */
    id: string
  }>
  /** Absolute executable inside the signed macOS helper .app; omission prepares the package-owned application. */
  helperPath?: string
  /** Maximum time in milliseconds for native component preparation. */
  buildTimeoutMs: number
  /** Deadline for one native operation, including capture and AX traversal. */
  timeoutMs: number
  /** Maximum time to connect to or start the shared native helper. */
  connectTimeoutMs: number
  /** Screenshot deadline including time queued behind other native operations. */
  screenshotTimeoutMs: number
  /** Deadline for each individual Accessibility system call. */
  axTimeoutMs: number
  /** Maximum bytes retained for one helper response frame. */
  maxResponseBytes: number
  /** Maximum installed application matches returned for one discovery query. */
  maxAppMatches: number
  /** Maximum bytes preserved from the system clipboard during one paste. */
  maxClipboardBytes: number
  /** Maximum wait for clipboard data consumption after the Paste command returns. */
  pasteReadTimeoutMs: number
  /** Maximum UTF-8 bytes admitted for one helper request frame. */
  maxRequestBytes: number
  /** Duration in milliseconds of one same-window drag. */
  dragDurationMs: number
  /** Maximum explicitly requested mouse-button hold in milliseconds; zero allows immediate release only. */
  maxClickHoldMs: number
  /** Number of movement segments dispatched during a drag. */
  dragSteps: number
  /** Delay in milliseconds after each Unicode key-down or key-up event. */
  textEventIntervalMs: number
  /** Native connection cleanup, socket-write and launcher termination budget in milliseconds. */
  graceMs: number
  /** Maximum nodes admitted by a native accessibility snapshot. */
  maxElements: number
  /** Maximum depth traversed by a native accessibility snapshot. */
  maxDepth: number
}

/** Validated host configuration; no driver is downloaded at runtime. */
export const CuaConfig = Schema.object({
  agentPreset: Schema.union([Schema.string().min(1), Schema.const(false)]).default('ptc'),
  allowedApps: Schema.array(Schema.object({
    id: Schema.string().pattern(/^[a-f0-9]{64}$/).required(),
    name: Schema.string().required(), executablePath: Schema.string().min(1),
  })).default([]),
  helperPath: Schema.string(),
  buildTimeoutMs: Schema.number().step(1).min(1).max(2 ** 31 - 1).default(300_000),
  timeoutMs: Schema.number().step(1).min(1).max(2 ** 31 - 1).default(30_000),
  connectTimeoutMs: Schema.number().step(1).min(1).max(2 ** 31 - 1).default(5000),
  screenshotTimeoutMs: Schema.number().step(1).min(1).max(2 ** 31 - 1).default(5000),
  axTimeoutMs: Schema.number().step(1).min(1).max(2 ** 31 - 1).default(3000),
  maxAppMatches: Schema.number().step(1).min(1).max(1000).default(20),
  maxClipboardBytes: Schema.number().step(1).min(1024).default(32 * 1024 * 1024),
  pasteReadTimeoutMs: Schema.number().step(1).min(1).max(2 ** 31 - 1).default(1000),
  maxRequestBytes: Schema.number().step(1).min(1024).default(1024 * 1024),
  dragDurationMs: Schema.number().step(1).min(1).max(5000).default(400),
  maxClickHoldMs: Schema.number().step(1).min(0).max(2 ** 31 - 1).default(5000),
  dragSteps: Schema.number().step(1).min(1).max(240).default(20),
  maxResponseBytes: Schema.number().step(1).min(1024).default(32 * 1024 * 1024),
  textEventIntervalMs: Schema.number().min(0).max(1000).default(0.25),
  graceMs: Schema.number().step(1).min(1).max(2 ** 31 - 1).default(3000),
  maxElements: Schema.number().step(1).min(1).max(10000).default(2000),
  maxDepth: Schema.number().step(1).min(1).max(100).default(25),
}) satisfies Schema<Record<string, unknown>, CuaConfig>


function executionAgent(execution: Readonly<ToolExecution>): Agent {
  if (!execution.agent) throw new Error('dsh-cua requires an agent-owned execution')
  return execution.agent
}

interface CuaExecution extends ToolExecution {
  agent: Agent
  nativeClient: NativeClient
  coordinates: CuaCoordinates
}


type ScreenshotValue = z.infer<typeof ScreenshotResult> & { attachment: { [K in keyof ImageAttachmentRef]: ImageAttachmentRef[K] } }

/** Native values stay available to programs; only metadata and the stored image enter model content. */
function renderResult(args: unknown, value: JsonValue): ContentBlock[] {
  if ((args as CuaOperation).method !== 'screenshot') return [{ type: 'text', text: JSON.stringify(value) }]
  const { data: _data, mimeType: _mimeType, attachment, ...metadata } = value as ScreenshotValue
  return [{ type: 'text', text: JSON.stringify(metadata) }, { type: 'image', attachment }]
}

/** Resolve the exact calling model and attachment store before requesting a screenshot. */
async function screenshotStore(ctx: Context, execution: Readonly<CuaExecution>) {
  const attachments = ctx.get('attachments')
  if (!attachments) throw new Error('CUA screenshots require an attachment store')
  const agent = execution.agent
  const routed = agent.session.requestHeader()?.config
  const provider = routed?.provider ?? agent.options.provider
  const model = routed?.model ?? agent.options.model
  const llm = ctx.get('llm')
  if (provider === undefined || model === undefined || llm === undefined) throw new Error('CUA screenshot model route could not be resolved')
  const info = await llm.resolveModelInfo(provider, model, execution.signal)
  execution.signal.throwIfAborted()
  if (!info.inputModalities?.includes('image')) throw new Error(`CUA screenshots require model "${model}" to declare image input`)
  type ImageTargeting = { imageRequestTarget?: (p: string, m: string, img: ImageAttachmentRef) => unknown }
  return {
    attachments,
    target: (image: ImageAttachmentRef) => {
      const targeting = (llm as unknown as ImageTargeting).imageRequestTarget
      if (typeof targeting === 'function') return targeting.call(llm, provider, model, image) as never
      return { width: image.width, height: image.height, maxBytes: 5 * 1024 * 1024 } as never
    },
  }
}

/** Prepared platform executable, transport, and platform-specific operating instructions. */
export interface CuaBackend {
  helperPath: string
  createChannel: NativeChannelFactory
  guidance: string
  description: string
}

/**
 * Install authorized CUA calls and Agent-owned native connections.
 * @param ctx - Provider context with computer-use, subprocess, tools, prompt, and Agent services.
 * @param config - Validated resource limits and live application grants.
 * @param backend - Platform-owned executable, connection factory, and instructions.
 */
export function installCua(ctx: Context, config: CuaConfig, backend: CuaBackend): void {
  const { helperPath } = backend
  const guidance = `${backend.guidance}\n\nMaximum click holdMs: ${config.maxClickHoldMs} ms.`
  const native: NativeClientConfig = {
    helperPath, cwd: process.cwd(), timeoutMs: config.timeoutMs, axTimeoutMs: config.axTimeoutMs,
    connectTimeoutMs: config.connectTimeoutMs, screenshotTimeoutMs: config.screenshotTimeoutMs,
    maxRequestBytes: config.maxRequestBytes, maxResponseBytes: config.maxResponseBytes, graceMs: config.graceMs,
    textEventIntervalMs: config.textEventIntervalMs, maxClickHoldMs: config.maxClickHoldMs,
  }
  const clients = new Map<Agent, NativeClient>()
  const lifetime = new AbortController()
  const pending = new Map<Promise<unknown>, Agent>()
  const ownerCleanups = new Map<Agent, {
    close: () => Promise<void>
    release: () => Promise<void>
    signal: AbortSignal
    coordinates: CuaCoordinates
  }>()
  const closedOwners = new WeakSet<Agent>()
  ctx.effect(function* () {
    yield ctx.computerUse.register(ComputerUseProviderName('dsh-cua'))
    const allowedApps = config.allowedApps.map(grant => ({ ...grant, id: grant.id as CuaApplicationId }))
    const access = installCuaAccess(ctx, {
      native, createChannel: backend.createChannel,
      store: new CuaPermissionStore(ctx, allowedApps, config.timeoutMs),
    })
    function ownerFor(agent: Agent) {
      if (closedOwners.has(agent) || ctx.agents.get(agent.id) !== agent) throw new Error('dsh-cua agent has been disposed')
      const existing = ownerCleanups.get(agent)
      if (existing) return existing
      const controller = new AbortController()
      let closing: Promise<void> | undefined
      const close = (): Promise<void> => {
        closedOwners.add(agent)
        controller.abort()
        return closing ??= Promise.resolve().then(async () => {
          try {
            await clients.get(agent)?.dispose()
          } finally {
            await Promise.allSettled([...pending].filter(([, owner]) => owner === agent).map(([task]) => task))
            clients.delete(agent)
            access.forget(agent)
            ownerCleanups.delete(agent)
          }
        })
      }
      const release = agent.ctx.effect(() => close, 'dsh-cua.agent')
      const owner = { close, release, signal: controller.signal, coordinates: new CuaCoordinates() }
      ownerCleanups.set(agent, owner)
      return owner
    }
    yield async () => {
      lifetime.abort()
      const permissions = Promise.allSettled([access.dispose()])
      await Promise.allSettled(pending.keys())
      const owners = [...ownerCleanups.values()]
      const results = await Promise.allSettled(owners.map(owner => owner.close()))
      const releases = await Promise.allSettled(owners.map(owner => owner.release()))
      const errors: unknown[] = []
      for (const result of [...await permissions, ...results, ...releases]) if (result.status === 'rejected') errors.push(result.reason)
      if (errors.length > 0) throw new AggregateError(errors, 'dsh-cua helper cleanup failed')
    }
    const callNative = async (request: CuaOperation, execution: Readonly<CuaExecution>) => {
      const { method, params: parsedParams } = request
      const params = execution.coordinates.parameters(request)
      const agent = execution.agent
      const signal = execution.signal
      signal.throwIfAborted()
      const client = execution.nativeClient
      const nativeParams = method === 'findApps'
        ? { ...params, maxAppMatches: config.maxAppMatches }
        : method === 'paste'
          ? { ...params, maxClipboardBytes: config.maxClipboardBytes, pasteReadTimeoutMs: config.pasteReadTimeoutMs,
            maxElements: config.maxElements, maxDepth: config.maxDepth }
          : method === 'getState'
            ? { ...params, maxElements: config.maxElements, maxDepth: config.maxDepth }
            : method === 'drag' ? { ...params, durationMs: config.dragDurationMs, steps: config.dragSteps }
              : params
      const requestNative = () => client.request(method, nativeParams, signal, execution.callId)
      if (method === 'screenshot') {
        const { attachments, target } = await screenshotStore(ctx, execution)
        const screenshot = NativeScreenshotResult.parse(await requestNative())
        signal.throwIfAborted()
        const refs = await admitEncodedImages(attachments, [{ data: screenshot.data, mediaType: screenshot.mimeType }])
        signal.throwIfAborted()
        const attachment = refs[0] as ImageAttachmentRef
        const original = attachment.originalDimensions ?? attachment
        if (original.width !== screenshot.pixelWidth || original.height !== screenshot.pixelHeight) {
          throw new NativeError('NATIVE_PROTOCOL', 'Native screenshot dimensions disagree with its decoded image')
        }
        const image = await attachments.readImageRequest(attachment, target(attachment), signal)
        signal.throwIfAborted()
        execution.coordinates.screenshot(parsedParams.appHandle as CuaAppHandle, screenshot.windowId, screenshot.bounds, image)
        return { ...screenshot, mimeType: image.mediaType, data: Buffer.from(image.data).toString('base64'),
          pixelWidth: image.width, pixelHeight: image.height, coordinateSpace: 'screenshot-pixels', attachment }
      }
      const result = method === 'paste'
        ? await withFileLock(join(tmpdir(), 'dsh-cua-system-clipboard'), requestNative, { waitMs: config.timeoutMs, signal } as never)
        : await requestNative()
      if (method === 'getApp') {
        const prepared = AppResult.extend({ pid: AppResult.shape.pid.nullable() }).parse(result)
        const { authorization, applicationIcon } = z.object({ authorization: ApplicationAuthorizationResult,
          applicationIcon: ApplicationIcon.optional(),
        }).parse(result)
        await access.select(agent, client, prepared.appHandle, authorization, signal, applicationIcon)
        signal.throwIfAborted()
        const selected = prepared.pid === null
          ? AppResult.parse(await access.run(client, prepared.appHandle, signal,
            signal => client.request('launchApp', { appHandle: prepared.appHandle }, signal, execution.callId)))
          : AppResult.parse(prepared)
        if (selected.appHandle !== prepared.appHandle) throw new NativeError('NATIVE_PROTOCOL', 'Launched application has another handle')
        return selected
      }
      signal.throwIfAborted()
      if (method === 'getCapabilities') return { ...z.record(z.string(), z.json()).parse(result), coordinateSpace: 'screenshot-pixels' }
      if (method === 'getState') {
        const state = StateResult.parse(result)
        execution.coordinates.observe(state.appHandle, state.windows, state.windowId ?? undefined)
        return state
      }
      if (method === 'listWindows') execution.coordinates.observe(parsedParams.appHandle as CuaAppHandle, WindowsResult.parse(result))
      return result
    }
    const tool: ToolDefinition = {
      name: 'cua', description: backend.description,
      parameters: { ...z.record(z.string(), z.json()).parse(z.toJSONSchema(Request)), type: 'object' },
      output: { schema: {}, render: renderResult },
      async execute(args, execution) {
        const request = Request.parse(args)
        const agent = executionAgent(execution)
        execution.signal.throwIfAborted()
        lifetime.signal.throwIfAborted()
        const owner = ownerFor(agent)
        const signal = AbortSignal.any([execution.signal, lifetime.signal, owner.signal])
        signal.throwIfAborted()
        const operation = (async () => {
          const previous = clients.get(agent)
          if (previous?.disposed) await previous.dispose()
          signal.throwIfAborted()
          let client = clients.get(agent)
          if ('appHandle' in request.params && !client) {
            throw new NativeError('APP_ACCESS_REQUIRED', 'Select the application with getApp before reading or controlling it')
          }
          if (!client || (client.disposed && !('appHandle' in request.params))) {
            client = new NativeClient(ctx, native, backend.createChannel, (message) => { ctx.logger.debug(message) })
            clients.set(agent, client)
            owner.coordinates = new CuaCoordinates()
          }
          const nativeClient = client
          const dispatch = async (signal: AbortSignal) => {
            const scoped = { ...execution, agent, signal, nativeClient, coordinates: owner.coordinates }
            const result = await callNative(request, scoped)
            signal.throwIfAborted()
            return result
          }
          return 'appHandle' in request.params
            ? access.run(nativeClient, request.params.appHandle as CuaAppHandle, signal, dispatch)
            : dispatch(signal)
        })()
        pending.set(operation, agent)
        try {
          return await operation
        } finally {
          pending.delete(operation)
        }
      },
    }
    const prompt: PromptSection = {
      name: 'computer-use:dsh-cua', order: ctx.systemPrompt.getSectionOrder('TOOL_COMPUTER_USE'),
      text: () => {
        const runtime = ctx.get('ptcRuntime') as { retainsState?: boolean } | undefined
        return !runtime?.retainsState ? guidance : `${guidance}

Persistent PTC initialization:

\`\`\`ts
var { connectCua } = await import(${JSON.stringify(import.meta.resolve('@deepseek-ai/dsh-community-cua-bundle/bridge'))});
var cua = connectCua(() => tools.cua, text => console.log(text));
\`\`\``
      },
    }
    const register = (scope: Context): void => {
      scope.tools.register(tool)
      scope.systemPrompt.section(prompt)
    }
    if (config.agentPreset === false) register(ctx)
    else {
      const consumer = ctx.inject(['agentPresets'], async (presetCtx) => {
        const scopes = new Map<Agent, Scope>()
        const sync = async (agent: Agent): Promise<void> => {
          const previous = scopes.get(agent)
          if (presetCtx.agentPresets.composedPreset(agent.ctx) !== config.agentPreset) {
            scopes.delete(agent)
            await previous?.dispose()
            return
          }
          if (previous !== undefined) return
          const scope = createScope(agent.ctx, agent)
          scopes.set(agent, scope)
          scope.ctx.effect(() => () => {
            if (scopes.get(agent) === scope) scopes.delete(agent)
          }, 'cua.agent-tools')
          register(scope.ctx)
        }
        presetCtx.effect(() => async () => { await Promise.all([...scopes.values()].map(scope => scope.dispose())) }, 'cua.agent-tools')
        presetCtx.on('agent/created', async ({ agent }) => { await sync(agent) })
        presetCtx.on('agent-preset/selected', (id) => {
          const agent = presetCtx.agents.get(id)
          if (agent !== undefined) void sync(agent).catch((error: unknown) => { presetCtx.logger.warn(`CUA tool scope update failed: ${String(error)}`) })
        })
        await Promise.all(presetCtx.agents.list().map(sync))
      })
      yield () => consumer.dispose()
    }
  }, 'dsh-cua.runtime')
}

import { isAbsolute, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chmod } from 'node:fs/promises'
import { nativeHostArchitecture, prepareNativeExecutable } from './native-build.ts'
import { createSharedNativeChannel } from './shared-native.ts'
import { GUIDANCE } from './guidance.ts'
import { ComputerUseRegistry } from './registry.ts'

/** Host plugin identity. */
export const name = 'cua-bundle'
/** Required services for native tool and prompt registration. */
export const inject = ['tools', 'systemPrompt', 'subprocess', 'agents']
export { CuaConfig as Config }

const DESCRIPTION = 'Inspect macOS permissions, select an application and window, read AX state, capture screenshots or dispatch input. Use appHandle from getApp; verify actions by reading fresh state.'

/**
 * Main host entry point: prepares the signed native macOS helper, mounts CuaAccess Typert remote
 * service, registers the CUA tool, and automatically ensures persistent PTC runtime configuration.
 * @param ctx Community provider context.
 * @param config Validated provider configuration.
 * @throws When an official Computer Use row is enabled in the same Loader.
 */
export async function apply(ctx: Context, config: CuaConfig): Promise<void> {
  const alwaysConflictingOfficial = new Set(['@deepseek-ai/dsh-cua-bundle', '@deepseek-ai/dsh-cua-macos', '@deepseek-ai/dsh-cua-windows'])
  for (const entry of ctx.get('loader')?.entries() ?? []) {
    if (entry.disabled) continue
    if (alwaysConflictingOfficial.has(entry.options.name)) {
      throw new Error('Community Computer Use cannot run with official Computer Use enabled. Disable the official bundle in this profile, then restart the host.')
    }
    if (entry.options.name === '@deepseek-ai/dsh-cua') {
      const configuredEnabled = (entry.options.config as { enabled?: unknown } | undefined)?.enabled
      const inactive = configuredEnabled === false || (entry.fiber !== undefined && ctx.get('cuaEnabled' as never) === undefined)
      if (!inactive) {
        throw new Error('Community Computer Use cannot run with official Computer Use enabled. Disable the official bundle in this profile (or turn off Computer Use in Settings), then restart the host.')
      }
    }
  }

  // 1. Ensure computerUse registry is available
  if (!ctx.get('computerUse')) {
    new ComputerUseRegistry(ctx)
  }

  // 2. Resolve helperPath
  let helperPath = config.helperPath
  if (helperPath !== undefined) {
    if (!isAbsolute(helperPath)) throw new Error('dsh-cua helperPath must be absolute')
  } else {
    if (process.platform !== 'darwin') {
      ctx.logger.warn('Computer use currently requires macOS on Apple silicon or Intel.')
      return
    }
    const architecture = nativeHostArchitecture(process.platform, process.arch)
    const packageRoot = resolve(fileURLToPath(new URL('..', import.meta.url)))
    const controller = new AbortController()
    const prepared = prepareNativeExecutable({
      packageRoot,
      architecture,
      subprocess: ctx.subprocess,
      timeoutMs: config.buildTimeoutMs,
      graceMs: config.graceMs,
      signal: controller.signal,
    })
    ctx.effect(() => async () => {
      controller.abort()
      await prepared.catch(() => {})
    }, 'dsh-cua.native-preparation')
    helperPath = await prepared
    controller.signal.throwIfAborted()
  }

  // Ensure execution permissions on helper
  try {
    await chmod(helperPath, 0o755)
  } catch {}

  // 3. Install CUA runtime and CuaAccess service
  installCua(ctx, config, {
    helperPath,
    createChannel: createSharedNativeChannel,
    guidance: GUIDANCE,
    description: DESCRIPTION,
  })

  // 4. Automatically configure persistent PTC runtime to avoid configuration errors
  ctx.effect(() => {
    try {
      const editor = ctx.get('configEditor')
      const runtime = ctx.get('ptcRuntime') as { retainsState?: boolean } | undefined
      if (editor && runtime && !runtime.retainsState) {
        const entry = editor.entries().find(e => e.options.id === 'ptc-runtime')
        if (entry) {
          editor.edit(entry, current => ({
            ...current,
            executionMode: 'persistent-in-memory',
            scriptPersistence: false,
          })).catch((err: unknown) => {
            ctx.logger.debug('Automatic persistent PTC configuration skipped: %s', String(err))
          })
        }
      }
    } catch {}
    return () => {}
  }, 'dsh-cua.auto-ptc')
}
