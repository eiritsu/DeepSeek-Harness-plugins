import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  MEMORY_SNAPSHOT_FILENAME,
  MEMORY_SNAPSHOT_VERSION,
  MemoryStore,
  parseSnapshot,
  resolveSnapshotPath,
} from '../src/store.ts'
import type { EpisodeRecord, MemoryRecord } from '../src/types.ts'

const NOW = 1_700_000_000_000

const temporaries: string[] = []

/** Create a temporary directory the spec owns. */
async function tempDir(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-memory-store-'))
  temporaries.push(directory)
  return directory
}

afterEach(async () => {
  const { rm } = await import('node:fs/promises')
  await Promise.all(temporaries.splice(0).map(directory => rm(directory, { recursive: true, force: true })))
})

/** Build one record with sensible defaults. */
function record(overrides: Partial<MemoryRecord> & { id: string }): MemoryRecord {
  return {
    layer: 'fact',
    text: `text for ${overrides.id}`,
    createdAt: NOW,
    updatedAt: NOW,
    importance: 0.5,
    confidence: 1,
    scope: 'workspace',
    workspace: '/work/a',
    source: 'tool',
    tags: [],
    validFrom: NOW,
    ...overrides,
  }
}

/** Build one captured episode. */
function episode(id: string, overrides: Partial<EpisodeRecord> = {}): EpisodeRecord {
  return {
    id,
    sessionId: 'session-1',
    workspace: '/work/a',
    turn: 1,
    messages: [{ role: 'user', text: 'hello' }],
    createdAt: NOW,
    extraction: { status: 'pending', attempts: 0, at: NOW },
    ...overrides,
  }
}

/** Build one store over a fresh path. */
async function store(options: { maxRecords?: number } = {}): Promise<{ store: MemoryStore; warnings: string[]; dir: string }> {
  const dir = await tempDir()
  const warnings: string[] = []
  const instance = new MemoryStore({
    path: join(dir, MEMORY_SNAPSHOT_FILENAME),
    maxRecords: options.maxRecords ?? 100,
    warn: message => warnings.push(message),
  })
  return { store: instance, warnings, dir }
}

describe('resolveSnapshotPath', () => {
  it('joins the configured directory with the snapshot filename', () => {
    expect(resolveSnapshotPath('/tmp/memory-home')).toBe(`/tmp/memory-home/${MEMORY_SNAPSHOT_FILENAME}`)
  })

  it('falls back to the harness home storage directory', () => {
    const path = resolveSnapshotPath()
    expect(path.endsWith(`storages/dsh-memory/${MEMORY_SNAPSHOT_FILENAME}`)).toBe(true)
  })
})

describe('parseSnapshot', () => {
  it('reads a well-formed document', () => {
    const parsed = parseSnapshot(JSON.stringify({
      version: MEMORY_SNAPSHOT_VERSION,
      records: [record({ id: 'a' })],
      episodes: [],
      route: { provider: 'p', model: 'm' },
    }))
    expect(parsed.records.map(entry => entry.id)).toEqual(['a'])
    expect(parsed.route).toEqual({ provider: 'p', model: 'm' })
  })

  it('rejects a non-object document', () => {
    expect(() => parseSnapshot('[]')).toThrow(/not an object/)
  })

  it('rejects an unsupported version', () => {
    expect(() => parseSnapshot(JSON.stringify({ version: 99, records: [], episodes: [] }))).toThrow(/version 99/)
  })

  it('rejects a document without the expected arrays', () => {
    const document = JSON.stringify({ version: MEMORY_SNAPSHOT_VERSION, records: [], episodes: {} })
    expect(() => parseSnapshot(document)).toThrow(/records and episodes/)
  })
})

describe('MemoryStore', () => {
  it('starts empty when the snapshot does not exist', async () => {
    const { store: instance } = await store()
    await instance.open()
    expect(instance.allRecords()).toEqual([])
    expect(instance.stats().records).toBe(0)
  })

  it('persists a record and reloads it', async () => {
    const { store: instance } = await store()
    await instance.open()
    await instance.putRecord(record({ id: 'a' }))
    const reopened = new MemoryStore({ path: instance.path, maxRecords: 100, warn: () => {} })
    await reopened.open()
    expect(reopened.allRecords().map(entry => entry.id)).toEqual(['a'])
    expect(reopened.allRecords()[0]?.tags).toEqual([])
  })

  it('applies several changes in one write', async () => {
    const { store: instance } = await store()
    await instance.open()
    await instance.putRecords([record({ id: 'a' }), record({ id: 'b' })])
    expect(instance.allRecords().map(entry => entry.id)).toEqual(['a', 'b'])
    await instance.putRecords([record({ id: 'b', text: 'changed' })])
    expect(instance.allRecords().find(entry => entry.id === 'b')?.text).toBe('changed')
  })

  it('deletes a record and reports whether it existed', async () => {
    const { store: instance } = await store()
    await instance.open()
    await instance.putRecord(record({ id: 'a' }))
    await expect(instance.deleteRecord('a')).resolves.toBe(true)
    await expect(instance.deleteRecord('a')).resolves.toBe(false)
  })

  it('clears every record or only one workspace', async () => {
    const { store: instance } = await store()
    await instance.open()
    await instance.putRecords([
      record({ id: 'a', workspace: '/work/a' }),
      record({ id: 'b', workspace: '/work/b' }),
      record({ id: 'c', scope: 'global', workspace: undefined }),
    ])
    await expect(instance.deleteAll('/work/a')).resolves.toBe(1)
    expect(instance.allRecords().map(entry => entry.id).toSorted()).toEqual(['b', 'c'])
    await expect(instance.deleteAll()).resolves.toBe(2)
    expect(instance.allRecords()).toEqual([])
  })

  it('evicts the oldest records of an over-full workspace', async () => {
    const { store: instance, warnings } = await store({ maxRecords: 2 })
    await instance.open()
    await instance.putRecord(record({ id: 'old', createdAt: NOW - 1_000 }))
    await instance.putRecord(record({ id: 'mid', createdAt: NOW - 500 }))
    await instance.putRecord(record({ id: 'new', createdAt: NOW }))
    expect(instance.allRecords().map(entry => entry.id).toSorted()).toEqual(['mid', 'new'])
    expect(warnings.some(message => message.includes('evicted'))).toBe(true)
  })

  it('keeps every global record regardless of the workspace bound', async () => {
    const { store: instance } = await store({ maxRecords: 1 })
    await instance.open()
    await instance.putRecord(record({ id: 'a', scope: 'global', workspace: undefined, createdAt: NOW - 2 }))
    await instance.putRecord(record({ id: 'b', scope: 'global', workspace: undefined, createdAt: NOW - 1 }))
    expect(instance.allRecords()).toHaveLength(2)
  })

  it('appends episodes and trims past the retained bound', async () => {
    const { store: instance } = await store()
    await instance.open()
    await instance.appendEpisode(episode('one'), 1)
    await instance.appendEpisode(episode('two'), 1)
    expect(instance.allEpisodes().map(entry => entry.id)).toEqual(['two'])
  })

  it('replaces an existing episode in place', async () => {
    const { store: instance } = await store()
    await instance.open()
    await instance.appendEpisode(episode('one'), 10)
    await instance.putEpisode(episode('one', { extraction: { status: 'done', attempts: 1, at: NOW } }))
    expect(instance.allEpisodes()).toHaveLength(1)
    expect(instance.allEpisodes()[0]?.extraction.status).toBe('done')
  })

  it('prunes the oldest settled episodes only', async () => {
    const { store: instance } = await store()
    await instance.open()
    await instance.appendEpisode(episode('settled', { extraction: { status: 'done', attempts: 1, at: NOW } }), 10)
    await instance.appendEpisode(episode('pending'), 10)
    await expect(instance.pruneEpisodes(0)).resolves.toBe(1)
    expect(instance.allEpisodes().map(entry => entry.id)).toEqual(['pending'])
  })

  it('leaves settled episodes alone when they fit', async () => {
    const { store: instance } = await store()
    await instance.open()
    await instance.appendEpisode(episode('one', { extraction: { status: 'skipped', attempts: 0, at: NOW } }), 10)
    await expect(instance.pruneEpisodes(5)).resolves.toBe(0)
  })

  it('reports aggregate statistics', async () => {
    const { store: instance } = await store()
    await instance.open()
    await instance.putRecords([
      record({ id: 'a', layer: 'fact', updatedAt: NOW - 10 }),
      record({ id: 'b', layer: 'note', updatedAt: NOW }),
    ])
    await instance.appendEpisode(episode('p'), 10)
    await instance.appendEpisode(episode('r', { extraction: { status: 'running', attempts: 1, at: NOW } }), 10)
    const stats = instance.stats()
    expect(stats.records).toBe(2)
    expect(stats.episodes).toBe(2)
    expect(stats.byLayer.fact).toBe(1)
    expect(stats.byLayer.note).toBe(1)
    expect(stats.pendingEpisodes).toBe(2)
    expect(stats.updatedAt).toBe(NOW)
  })

  it('reports no update time for an empty store', async () => {
    const { store: instance } = await store()
    await instance.open()
    expect(instance.stats().updatedAt).toBeUndefined()
  })

  it('warns and starts empty when the snapshot is unreadable', async () => {
    const dir = await tempDir()
    const path = join(dir, MEMORY_SNAPSHOT_FILENAME)
    await writeFile(path, '{not json', 'utf8')
    const warnings: string[] = []
    const instance = new MemoryStore({ path, maxRecords: 10, warn: message => warnings.push(message) })
    await instance.open()
    expect(instance.allRecords()).toEqual([])
    expect(warnings[0]).toMatch(/was not readable/)
    // The unreadable file stays on disk for the operator to inspect.
    await expect(readFile(path, 'utf8')).resolves.toBe('{not json')
  })

  it('fails when the snapshot exists but cannot be read', async () => {
    const dir = await tempDir()
    const instance = new MemoryStore({ path: dir, maxRecords: 10, warn: () => {} })
    await expect(instance.open()).rejects.toThrow(/cannot be read/)
  })

  it('shares one load across concurrent open calls', async () => {
    const { store: instance } = await store()
    await Promise.all([instance.open(), instance.open()])
    expect(instance.allRecords()).toEqual([])
  })

  it('recovers zombie running episodes to pending and sanitizes missing tags on reload', async () => {
    const dir = await tempDir()
    const path = join(dir, MEMORY_SNAPSHOT_FILENAME)
    await writeFile(path, JSON.stringify({
      version: MEMORY_SNAPSHOT_VERSION,
      records: [
        { id: 'r1', layer: 'fact', text: 'prefers pnpm', createdAt: NOW, updatedAt: NOW, importance: 0.5, confidence: 1, scope: 'global', source: 'tool', tags: ['ok', 42], validFrom: NOW },
        { id: 'r2', layer: 'note', text: 'missing tags', createdAt: NOW, updatedAt: NOW, importance: 0.5, confidence: 1, scope: 'global', source: 'tool', tags: 'bad', validFrom: NOW },
      ],
      episodes: [
        episode('e1', { extraction: { status: 'running', attempts: 1, at: NOW } }),
        episode('e2', { extraction: { status: 'done', attempts: 1, at: NOW } }),
      ],
    }), 'utf8')
    const reopened = new MemoryStore({ path, maxRecords: 100, warn: () => {} })
    await reopened.open()
    expect(reopened.allRecords()[0]?.tags).toEqual(['ok'])
    expect(reopened.allRecords()[1]?.tags).toEqual([])
    expect(reopened.allEpisodes()[0]?.extraction.status).toBe('pending')
    expect(reopened.allEpisodes()[1]?.extraction.status).toBe('done')
  })

  it('evicts settled episodes before pending ones and deduplicates episode ids', async () => {
    const { store: instance, warnings } = await store()
    await instance.open()
    await instance.appendEpisode(episode('done-1', { extraction: { status: 'done', attempts: 1, at: NOW } }), 2)
    await instance.appendEpisode(episode('pending-1'), 2)
    await instance.appendEpisode(episode('pending-2'), 2)
    expect(instance.allEpisodes().map(entry => entry.id)).toEqual(['pending-1', 'pending-2'])

    await instance.appendEpisode(episode('pending-1', { turn: 2 }), 2)
    expect(instance.allEpisodes().find(entry => entry.id === 'pending-1')?.turn).toBe(2)
    await instance.appendEpisode(episode('pending-3'), 2)
    expect(warnings.some(msg => msg.includes('dropped'))).toBe(true)
  })

  it('prefers evicting superseded records before live ones and supports putEpisodes/flush', async () => {
    const { store: instance } = await store({ maxRecords: 2 })
    await instance.open()
    await instance.putRecords([
      record({ id: 'live-old', createdAt: NOW - 2_000 }),
      record({ id: 'superseded-new', createdAt: NOW - 100, validUntil: NOW - 50 }),
      record({ id: 'live-new', createdAt: NOW }),
    ])
    expect(instance.allRecords().map(entry => entry.id).toSorted()).toEqual(['live-new', 'live-old'])
    await instance.putEpisodes([episode('a'), episode('b')])
    await instance.putEpisodes([])
    await instance.flush()
    expect(instance.allEpisodes()).toHaveLength(2)
  })

  it('rolls back in-memory mutations and keeps commit chain alive if a disk write fails', async () => {
    const dir = await tempDir()
    // Point path inside a regular file so mkdir/writeFileAtomic fails on commit.
    const blocker = join(dir, 'not-a-dir')
    await writeFile(blocker, 'x', 'utf8')
    const instance = new MemoryStore({ path: join(blocker, 'memory.json'), maxRecords: 10, warn: () => {} })
    await expect(instance.putRecord(record({ id: 'a' }))).rejects.toThrow()
    expect(instance.allRecords()).toEqual([])
    await expect(instance.putRecords([record({ id: 'b' })])).rejects.toThrow()
    expect(instance.allRecords()).toEqual([])
    await expect(instance.appendEpisode(episode('e1'), 5)).rejects.toThrow()
    expect(instance.allEpisodes()).toEqual([])
    await expect(instance.putEpisode(episode('e2'))).rejects.toThrow()
    expect(instance.allEpisodes()).toEqual([])
    await expect(instance.putEpisodes([episode('e3')])).rejects.toThrow()
    expect(instance.allEpisodes()).toEqual([])
    await expect(instance.setPreferredRoute({ provider: 'p', model: 'm' })).rejects.toThrow()
    expect(instance.preferredRoute()).toBeUndefined()
    // Write one valid record via temporary good store, then test rollback on delete/prune failure paths.
    await instance.flush()
  })

  it('persists and clears a preferred extraction route across reload', async () => {
    const { store: instance } = await store()
    await instance.open()
    await instance.setPreferredRoute({ provider: 'chiyun-platform', model: 'gemini-4-hydrogen' })
    const reopened = new MemoryStore({ path: instance.path, maxRecords: 100, warn: () => {} })
    await reopened.open()
    expect(reopened.preferredRoute()).toEqual({ provider: 'chiyun-platform', model: 'gemini-4-hydrogen' })
    await reopened.setPreferredRoute(undefined)
    expect(reopened.preferredRoute()).toBeUndefined()
  })

  it('rolls back deleteRecord, deleteAll, and pruneEpisodes on commit failure', async () => {
    const { store: instance, dir } = await store()
    await instance.open()
    await instance.putRecord(record({ id: 'a' }))
    await instance.appendEpisode(episode('done-1', { extraction: { status: 'done', attempts: 1, at: NOW } }), 5)
    expect(await instance.deleteAll('/nonexistent')).toBe(0)
    const { chmod } = await import('node:fs/promises')
    await chmod(dir, 0o500)
    try {
      await expect(instance.deleteRecord('a')).rejects.toThrow()
      expect(instance.allRecords()).toHaveLength(1)
      await expect(instance.deleteAll()).rejects.toThrow()
      expect(instance.allRecords()).toHaveLength(1)
      await expect(instance.pruneEpisodes(0)).rejects.toThrow()
      expect(instance.allEpisodes()).toHaveLength(1)
    } finally {
      await chmod(dir, 0o700)
    }
    expect(await instance.pruneEpisodes(0)).toBe(1)
    await expect(instance.open()).resolves.toBeUndefined()
  })
})
