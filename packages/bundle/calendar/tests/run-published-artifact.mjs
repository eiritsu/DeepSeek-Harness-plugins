/** Exercise an extracted tarball with the published Host runtime beside it. */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'

assert.ok(process.argv[2], 'Supply the extracted Calendar package directory with its runtime dependencies installed')
const packageRoot = resolve(process.argv[2])
const mount = createRequire(join(packageRoot, 'package.json'))
const load = name => import(pathToFileURL(mount.resolve(`@deepseek-ai/${name}`)).href)
const { Context } = await load('cordis')
const { TYPERT } = await load('dsh-calendar/typert')
const { default: remote } = await load('dsh-calendar/remote')
const method = name => TYPERT.invocations.find(entry => entry.method === name)
const { default: Loader } = await load('cordis-plugin-loader')
const yaml = mount('yaml')
const session = await load('dsh-session')
const sharedStore = session.default === undefined
const SessionStore = sharedStore ? (await load('dsh-session-store')).default : session.default
const home = mkdtempSync(join(tmpdir(), 'dsh-calendar-release-smoke-'))
const ctx = new Context()
try {
  ctx.baseUrl = pathToFileURL(join(packageRoot, 'fixture.yml')).href
  await ctx.plugin(Loader)
  const add = (name, config = {}) => ctx.loader.create({ name: `@deepseek-ai/${name}`, config })
  await add('dsh-typert-registry')
  await add('dsh-session-projection')
  await add('dsh-agent')
  await add('dsh-storage')
  await add('dsh-storage-json', { root: join(home, 'storage') })
  await add('dsh-storage-domain', { backend: 'json' })
  await add('dsh-session-persistence-jsonl', { root: join(home, 'sessions') })
  await ctx.plugin(SessionStore)
  if (sharedStore) await add('dsh-session-data-persisted')
  const scheduleEntry = await add('dsh-schedule')
  const [{ insert: [row] }] = yaml.parse(readFileSync(join(packageRoot, 'cordis.patch.yml'), 'utf8'))
  const entryId = await ctx.loader.create({ id: row.id, name: row.name, config: row.config })
  await ctx.loader.await()
  const typertLoader = await load('dsh-typert-loader')
  await ctx.plugin({ inject: typertLoader.inject, apply: typertLoader.apply }, {})
  const sessionId = session.SessionId('session-calendar-release-smoke')
  if (sharedStore) {
    const data = await ctx.sessionData.create(sessionId, { cwd: home })
    await ctx.sessionPersistence.flush()
    const prepared = ctx.sessions.prepare(data, { mode: 'create' })
    ctx.effect(() => ctx.sessions.enter(prepared))
    ctx.sessions.announce(prepared)
  } else {
    const live = ctx.sessions.create(sessionId, { meta: { cwd: home } })
    const handle = await ctx.sessionPersistence.create(live.header)
    await handle.flush()
    await handle.close()
  }
  const now = Date.now()
  const range = { rangeStart: new Date(now).toISOString(), rangeEnd: new Date(now + 5 * 86_400_000).toISOString() }
  assert.equal((await ctx.calendar.snapshot(range)).serviceAvailable, true)
  const invalid = await ctx.calendar.createTask({ sessionId, title: '', prompt: 'Synthetic test only', every_seconds: 3600 })
  assert.equal(invalid.code, 'invalid_prompt')
  assert.equal((await ctx.schedule.catalog()).length, 0)
  const created = await ctx.calendar.createTask({ sessionId, title: 'Test', prompt: 'Synthetic test only', at: new Date(now + 86_400_000).toISOString() })
  assert.equal(created.ok, true, JSON.stringify(created))
  const { id, record, updatedAt } = created.task
  assert.deepEqual((await ctx.schedule.view({id})).target, { kind: 'session', sessionId })
  const snapshot = await ctx.calendar.snapshot(range)
  assert.deepEqual(snapshot.tasks, [created.task])
  assert.equal(snapshot.occurrences[0].sessionId, sessionId)
  const update = { id, sessionId, expected: record, expectedUpdatedAt: updatedAt, title: 'Edited' }
  assert.deepEqual(method('updateTask').parameters[0].codec.create().parse(update), update)
  assert.equal(method('updateTask').parameters[0].codec.create().safeParse({ ...update, expectedUpdatedAt: 1 }).success, false)
  assert.ok(remote)
  const edited = await ctx.calendar.updateTask(update)
  assert.equal(edited.ok, true, JSON.stringify(edited))
  assert.equal((await ctx.schedule.view({id})).title, 'Edited')
  assert.equal((await ctx.calendar.updateTask({ id, sessionId, expected: record, expectedUpdatedAt: updatedAt, title: 'Stale' })).code, 'schedule_conflict')
  assert.equal((await ctx.calendar.deleteTask({ id, sessionId: 'wrong-session', expectedUpdatedAt: edited.task.updatedAt })).code, 'schedule_not_found')
  assert.equal((await ctx.calendar.deleteTask({ id, sessionId, expectedUpdatedAt: updatedAt })).code, 'schedule_conflict')
  assert.deepEqual(await ctx.calendar.deleteTask({ id, sessionId, expectedUpdatedAt: edited.task.updatedAt }), { ok: true, id })
  assert.equal((await ctx.schedule.view({id})).code, 'schedule_not_found')
  const start = new Date(now + 86_400_000).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z')
  const native = await ctx.schedule.create({ title: 'Native rule', prompt: 'Synthetic RRULE', target: {kind: 'session', sessionId}, timing: {kind: 'rrule', rrule: `DTSTART:${start}\nRRULE:FREQ=DAILY;COUNT=3`} })
  const nativeSnapshot = await ctx.calendar.snapshot(range)
  assert.equal(nativeSnapshot.tasks[0].record.kind, 'rrule')
  assert.deepEqual(method('snapshot').result.create().parse(nativeSnapshot), nativeSnapshot)
  assert.equal(nativeSnapshot.occurrences.filter(item => item.taskId === native.id).length, 3)
  await ctx.schedule.edit({ id: native.id, action: 'update', patch: {active: false} })
  assert.equal((await ctx.calendar.snapshot(range)).tasks[0].status, 'paused')
  await ctx.loader.update(scheduleEntry, {disabled: true})
  await ctx.loader.await()
  assert.equal((await ctx.calendar.snapshot(range)).serviceAvailable, false)
  assert.equal((await ctx.calendar.saveEntry({title: 'Local entry', allDay: false, startsAt: new Date(now + 60_000).toISOString()})).ok, true)
  await ctx.loader.update(entryId, { disabled: true })
  await ctx.loader.await()
  assert.equal(ctx.get('calendar'), undefined)
  console.log('Calendar loaded: session-bound create/snapshot/edit, stale and wrong-target rejection, delete, native RRULE/paused and local entry passed')
} finally {
  try {
    await ctx.fiber.dispose()
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}
