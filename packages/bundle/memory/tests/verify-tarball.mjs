/** Verify the packed DSH-Memory artifact installs, loads through the Loader, and serves its memory surface. */
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile, readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { once } from 'node:events'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import SessionStore from '@deepseek-ai/dsh-session'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import { boot, loadOverlayPatches } from '../../../boot/app-boot/lib/index.js'

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const repositoryRoot = resolve(packageRoot, '../../..')
const destination = await mkdtemp(join(tmpdir(), 'dsh-memory-package-'))

/**
 * Reject a packed entry that imports a package the manifest does not declare.
 * @param source - built entry source.
 * @param manifest - packed package manifest.
 */
function assertImportClosure(source, manifest) {
  const declared = new Set([...Object.keys(manifest.dependencies ?? {}), ...Object.keys(manifest.peerDependencies ?? {})])
  // Match only module-level import/export statements, never prose inside a string literal.
  const imports = [...source.matchAll(/^\s*(?:import|export)[^;\n]*?from\s*['"]([^'"]+)['"]/gm)].map(match => match[1])
  for (const specifier of imports) {
    if (specifier.startsWith('.') || specifier.startsWith('node:')) continue
    const name = specifier.startsWith('@') ? specifier.split('/').slice(0, 2).join('/') : specifier.split('/')[0]
    if (!declared.has(name)) throw new Error(`Runtime import ${name} is not declared in the packed manifest`)
  }
}

/** A `llm` stub answering one extraction request with a fixed candidate list. */
function llmStub(requests) {
  return {
    listProviders: () => [{ id: 'stub', name: 'Stub Provider' }],
    listModels: async () => [{ id: 'stub-model', name: 'Stub Model' }],
    async *stream(options) {
      const prompt = options.messages.flatMap(message => message.content).map(block => block.text ?? '').join('')
      requests.push({ system: options.system, prompt })
      const reply = '{"memories":[{"text":"The user prefers pnpm for every repository","tags":["tooling"],"importance":0.8,"layer":"fact"}]}'
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text: reply }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: reply } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  }
}

let context
let server
try {
  execFileSync('pnpm', ['pack', '--pack-destination', destination], { cwd: packageRoot, stdio: 'pipe' })
  const archives = (await readdir(destination)).filter(file => file.endsWith('.tgz'))
  if (archives.length !== 1 || archives[0] === undefined) throw new Error(`Expected one packed archive; found ${archives.length}`)
  const archive = join(destination, archives[0])
  const entries = new Set(execFileSync('tar', ['-tzf', archive], { encoding: 'utf8' }).trim().split('\n'))
  for (const entry of ['package/lib/index.js', 'package/lib/client.js', 'package/cordis.patch.yml', 'package/lib/types/index.d.ts']) {
    if (!entries.has(entry)) throw new Error(`Packed archive is missing ${entry}`)
  }
  const manifest = JSON.parse(execFileSync('tar', ['-xOf', archive, 'package/package.json'], { encoding: 'utf8' }))
  assertImportClosure(execFileSync('tar', ['-xOf', archive, 'package/lib/index.js'], { encoding: 'utf8' }), manifest)

  const unpacked = join(destination, 'unpacked')
  await mkdir(unpacked)
  execFileSync('tar', ['-xzf', archive, '-C', unpacked])
  const packageDir = join(unpacked, 'package')
  const runtimeHome = await mkdtemp(join(tmpdir(), 'dsh-memory-loader-'))
  const profileDir = join(runtimeHome, 'profile')
  const profilePackage = join(profileDir, 'node_modules', manifest.name)
  await mkdir(dirname(profilePackage), { recursive: true })
  await symlink(packageDir, profilePackage, 'dir')
  for (const dependency of [...new Set([...Object.keys(manifest.dependencies ?? {}), ...Object.keys(manifest.peerDependencies ?? {})])].sort()) {
    const bundled = join(packageDir, 'node_modules', dependency)
    await mkdir(dirname(bundled), { recursive: true })
    await symlink(join(packageRoot, 'node_modules', dependency), bundled, 'dir')
    const profileDependency = join(profileDir, 'node_modules', dependency)
    await mkdir(dirname(profileDependency), { recursive: true })
    await symlink(join(packageRoot, 'node_modules', dependency), profileDependency, 'dir')
  }

  const requests = []
  const routes = new Map()
  server = createServer((request, response) => {
    const handler = routes.get(request.url)
    if (handler === undefined) {
      response.writeHead(404)
      response.end()
      return
    }
    void handler(request, response)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('The verification server did not bind a TCP port')

  await writeFile(join(profileDir, 'cordis.yml'), '[]\n')
  const overlayPath = join(profileDir, 'cordis.patch.yml')
  await writeFile(overlayPath, [
    '- insert:',
    `    - id: memory\n      name: '${manifest.name}'\n      config:`,
    `        storageDir: '${join(runtimeHome, 'memory')}'`,
    '        captureEnabled: true',
    '        extractionEnabled: true',
    '        recallEnabled: true',
    '        httpEnabled: true',
    '        extraction:',
    "          route:\n            provider: 'stub'\n            model: 'stub-model'",
    '',
  ].join('\n'))
  const profileContext = {
    name: 'memory-tarball-smoke', dir: profileDir, patchPath: overlayPath,
    installAnchor: join(repositoryRoot, 'package.json'), cwd: runtimeHome, home: runtimeHome,
    startedBundles: [manifest.name], overlays: [], telemetryDisabledEnv: undefined,
  }
  context = await boot('memory-tarball-smoke', join(profileDir, 'cordis.yml'), [
    ...loadOverlayPatches('memory-tarball-smoke', join(packageDir, 'cordis.patch.yml')),
    ...loadOverlayPatches('memory-tarball-smoke', overlayPath),
  ], async (host) => {
    host.provide('profileContext', profileContext)
    host.provide('llm', llmStub(requests))
    host.provide('webServer', {
      register: (route) => {
        routes.set(route.path, route.handler)
        return () => { routes.delete(route.path) }
      },
    })
    // Mount the services the memory row injects so its fiber can activate.
    await host.plugin(SessionStore)
    await host.plugin(AgentRegistry)
    await host.plugin(SystemPrompt, {})
    await host.plugin(ToolRuntime)
  })

  const row = context.loader.entries().find(entry => entry.options.id === 'memory')
  if (row?.options.name !== manifest.name || row.fiber?.state !== 2) throw new Error('The packed Host bundle did not become active in the Loader')
  if (context.memory === undefined) throw new Error('The packed bundle did not publish the memory service')
  if (!routes.has('/dsh-memory/state')) throw new Error('The packed bundle did not register its Settings route')

  // One write round-trips through the snapshot the Settings page reads.
  await context.memory.writeMemory({ text: 'The user prefers pnpm over npm' }, { source: 'tool', workspace: '/work/smoke' })
  const stateResponse = await fetch(`http://127.0.0.1:${address.port}/dsh-memory/state`)
  const state = await stateResponse.json()
  if (stateResponse.status !== 200 || state.stats.records !== 1) throw new Error('The packed Settings route did not report the stored record')
  if (state.records[0]?.text !== 'The user prefers pnpm over npm') throw new Error('The Settings route did not project the stored statement')
  if (!Array.isArray(state.availableProviders) || state.availableProviders[0]?.id !== 'stub') {
    throw new Error('The packed Settings route did not expose available DSH providers')
  }

  // Recall runs on root sessions and skips subagent sessions.
  const { agentEvents } = await import('@deepseek-ai/dsh-agent')
  const { createUserMessage } = await import('@deepseek-ai/dsh-llm')
  const rootSession = context.sessions.create(undefined, { meta: { cwd: '/work/smoke' } })
  const subSession = context.sessions.create(undefined, { meta: { cwd: '/work/smoke', origin: 'subagent' } })
  const rootAgent = { id: rootSession.id, session: rootSession }
  const subAgent = { id: subSession.id, session: subSession }
  const humanMessage = createUserMessage({ content: [{ type: 'text', text: 'Should I use pnpm?' }], source: { kind: 'user' } })
  const rootPreStep = await agentEvents(context, rootAgent).waterfall(
    'agent/pre-step',
    { messages: [humanMessage], turn: 1, step: 1, signal: new AbortController().signal },
    async () => ({ kind: 'enter', messages: [humanMessage] }),
  )
  if (rootPreStep.kind !== 'enter' || rootPreStep.messages.length !== 2) {
    throw new Error('Recall did not inject <memory-context> for a root session')
  }
  const subPreStep = await agentEvents(context, subAgent).waterfall(
    'agent/pre-step',
    { messages: [humanMessage], turn: 1, step: 1, signal: new AbortController().signal },
    async () => ({ kind: 'enter', messages: [humanMessage] }),
  )
  if (subPreStep.kind !== 'enter' || subPreStep.messages.length !== 1) {
    throw new Error('Recall unexpectedly injected memories into a subagent session')
  }

  // Search and delete round-trip over HTTP POST with application/json.
  const searchResponse = await fetch(`http://127.0.0.1:${address.port}/dsh-memory/search`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: 'pnpm', workspace: '/work/smoke' }),
  })
  if (searchResponse.status !== 200) throw new Error('The packed search route rejected a valid JSON POST')

  // Manual model selection round-trips through POST /dsh-memory/route.
  const routeResponse = await fetch(`http://127.0.0.1:${address.port}/dsh-memory/route`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ provider: 'stub', model: 'stub-model' }),
  })
  if (routeResponse.status !== 200) throw new Error('The packed route endpoint failed to update extractionRoute')

  // Extraction runs through the stub route and stores one candidate.
  const store = context.memory
  await store.writeMemory({ text: 'seed statement for extraction', layer: 'note' }, { source: 'tool', workspace: '/work/smoke' })
  const session = context.sessions.create(undefined, { meta: { cwd: '/work/smoke' } })
  session.append('turn/start', { turn: 1 })
  session.append('user/message', {
    id: 'smoke-message',
    role: 'user',
    content: [{ type: 'text', text: 'Remember that I prefer pnpm for every repository, please' }],
    source: { kind: 'user' },
  }, { surfaceOp: 'append' })
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  await new Promise(resolve => setImmediate(resolve))
  await context.memory.extract()
  if (requests.length === 0) throw new Error('Extraction did not dispatch a model request')
  const after = await (await fetch(`http://127.0.0.1:${address.port}/dsh-memory/state`)).json()
  if (!after.records.some(record => record.text === 'The user prefers pnpm for every repository')) {
    throw new Error('Extraction did not store the extracted candidate')
  }

  const snapshot = JSON.parse(await readFile(join(runtimeHome, 'memory', 'memory.json'), 'utf8'))
  if (snapshot.version !== 1) throw new Error('The snapshot document version is not the packed format')

  await row.fiber.dispose()
  if (routes.has('/dsh-memory/state')) throw new Error('Disposing the bundle left its Settings route registered')
  await rm(runtimeHome, { recursive: true, force: true })
  process.stdout.write(`Verified ${archive}: client and host artifacts are packed; the packed Host loaded through Cordis Loader, published ctx.memory, served /dsh-memory/state, captured a turn, extracted through the model route, and wrote a durable snapshot.\n`)
} finally {
  await context?.fiber.dispose()
  if (server?.listening) {
    const closed = once(server, 'close')
    server.close()
    await closed
  }
  await rm(destination, { recursive: true, force: true })
}
