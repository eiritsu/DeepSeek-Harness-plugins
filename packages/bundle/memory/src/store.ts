/**
 * Durable local store for memory records and captured episodes.
 *
 * The store keeps one JSON snapshot under the harness home and rewrites it
 * through `writeFileAtomic`, so a reader observes either the previous or the
 * next complete document. Reads are synchronous from memory; writes resolve
 * only after the snapshot is durable.
 * @module @deepseek-ai/dsh-memory/store
 */

import { mkdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths'
import type { EpisodeRecord, MemoryLayer, MemoryRecord, MemoryStats } from './types.ts'

/** Snapshot document format version. */
export const MEMORY_SNAPSHOT_VERSION = 1

/** Directory under the harness home that holds product storage. */
export const MEMORY_STORAGE_DIRNAME = 'storages'

/** This plugin's directory name under {@link MEMORY_STORAGE_DIRNAME}. */
export const MEMORY_SUBDIRECTORY = 'dsh-memory'

/** Snapshot file name inside the plugin directory. */
export const MEMORY_SNAPSHOT_FILENAME = 'memory.json'

/** Owner-only file mode for the snapshot. */
const SNAPSHOT_MODE = 0o600

/** Owner-only mode for created directories. */
const DIRECTORY_MODE = 0o700

/** Persisted snapshot document. */
interface SnapshotDocument {
  readonly version: number
  readonly records: readonly MemoryRecord[]
  readonly episodes: readonly EpisodeRecord[]
  readonly route?: { readonly provider: string; readonly model: string }
}

/** Empty per-layer counts. */
function emptyLayerCounts(): Record<MemoryLayer, number> {
  return { fact: 0, note: 0, schema: 0, summary: 0 }
}

/**
 * Resolve the snapshot path for one deployment.
 * @param configured - configured directory, when the deployment pins one.
 * @returns the absolute snapshot file path.
 */
export function resolveSnapshotPath(configured?: string): string {
  const directory = configured ?? join(resolveDshHome(), MEMORY_STORAGE_DIRNAME, MEMORY_SUBDIRECTORY)
  return join(directory, MEMORY_SNAPSHOT_FILENAME)
}

/** Whether a decoded value is an array of objects carrying string ids. */
function hasStringIds(value: unknown): boolean {
  return Array.isArray(value) && value.every(entry => typeof entry === 'object' && entry !== null
    && typeof (entry as { id?: unknown }).id === 'string')
}

/**
 * Decode one snapshot document.
 * @param text - snapshot file contents.
 * @returns records and episodes in file order.
 * @throws when the document is not an object of the expected arrays.
 */
export function parseSnapshot(text: string): {
  records: MemoryRecord[]
  episodes: EpisodeRecord[]
  route?: { readonly provider: string; readonly model: string }
} {
  const decoded: unknown = JSON.parse(text)
  if (typeof decoded !== 'object' || decoded === null || Array.isArray(decoded)) throw new Error('snapshot is not an object')
  const document = decoded as Partial<SnapshotDocument>
  if (document.version !== MEMORY_SNAPSHOT_VERSION) {
    throw new Error(`snapshot version ${String(document.version)} is not supported`)
  }
  if (!hasStringIds(document.records) || !hasStringIds(document.episodes)) {
    throw new Error('snapshot does not hold records and episodes arrays')
  }
  const candidateRoute = (decoded as { route?: unknown }).route
  const route = typeof candidateRoute === 'object' && candidateRoute !== null && !Array.isArray(candidateRoute)
    && typeof (candidateRoute as { provider?: unknown }).provider === 'string'
    && typeof (candidateRoute as { model?: unknown }).model === 'string'
    && (candidateRoute as { provider: string }).provider !== ''
    && (candidateRoute as { model: string }).model !== ''
    ? { provider: (candidateRoute as { provider: string }).provider, model: (candidateRoute as { model: string }).model }
    : undefined
  return {
    records: document.records as MemoryRecord[],
    episodes: document.episodes as EpisodeRecord[],
    ...route === undefined ? {} : { route },
  }
}

/** Options the store needs from its owner. */
export interface MemoryStoreOptions {
  /** Absolute snapshot file path. */
  readonly path: string
  /** Retained record count per workspace before the oldest are evicted. */
  readonly maxRecords: number
  /** Diagnostic sink for recovery and eviction messages. */
  readonly warn: (message: string) => void
}

/**
 * In-memory index over one durable snapshot.
 *
 * A snapshot that fails to decode is preserved on disk and the store starts
 * empty, so a corrupt file never blocks the plugin from loading.
 */
export class MemoryStore {
  private records: MemoryRecord[] = []
  private episodes: EpisodeRecord[] = []
  private route: { readonly provider: string; readonly model: string } | undefined
  private ready: Promise<void> | undefined
  private chain: Promise<void> = Promise.resolve()

  constructor(private readonly options: MemoryStoreOptions) {}

  /** Absolute snapshot file path. */
  get path(): string {
    return this.options.path
  }

  /**
   * Load the snapshot once; later calls share the settled promise.
   * @returns fulfillment after the first load settled.
   */
  open(): Promise<void> {
    this.ready ??= this.load()
    return this.ready
  }

  private async load(): Promise<void> {
    let text: string
    try {
      text = await readFile(this.options.path, 'utf8')
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      throw new Error(`memory: snapshot "${this.options.path}" cannot be read: ${String(error)}`)
    }
    try {
      const decoded = parseSnapshot(text)
      const normalizedRecords: MemoryRecord[] = []
      for (const record of decoded.records) {
        const tags = Array.isArray((record as { tags?: unknown }).tags)
          ? record.tags.filter((tag): tag is string => typeof tag === 'string')
          : []
        normalizedRecords.push({ ...record, tags })
      }
      this.records = normalizedRecords
      this.episodes = decoded.episodes.map(episode => (
        episode.extraction.status === 'running'
          ? { ...episode, extraction: { ...episode.extraction, status: 'pending' as const } }
          : episode
      ))
      this.route = decoded.route
    } catch (error: unknown) {
      const detail = error instanceof Error ? error.message : /* v8 ignore next -- parseSnapshot throws Error */ String(error)
      this.options.warn(`memory: snapshot "${this.options.path}" was not readable (${detail}); starting empty and leaving the file in place`)
    }
  }

  /** Persist the current state after an in-memory change. */
  private commit(): Promise<void> {
    const document: SnapshotDocument = {
      version: MEMORY_SNAPSHOT_VERSION,
      records: this.records,
      episodes: this.episodes,
      ...this.route === undefined ? {} : { route: this.route },
    }
    const snapshot = `${JSON.stringify(document, undefined, 2)}\n`
    const write = this.chain.catch(() => undefined).then(async () => {
      await mkdir(dirname(this.options.path), { recursive: true, mode: DIRECTORY_MODE })
      await writeFileAtomic(this.options.path, snapshot, { mode: SNAPSHOT_MODE, dirMode: DIRECTORY_MODE })
    })
    this.chain = write
    return write
  }

  /**
   * Wait until all queued disk writes have settled.
   * @returns fulfillment after pending writes finish or settle.
   */
  async flush(): Promise<void> {
    await this.chain.catch(() => undefined)
  }

  /**
   * Read every record.
   * @returns records in insertion order.
   */
  allRecords(): readonly MemoryRecord[] {
    return this.records
  }

  /**
   * Read every captured episode.
   * @returns episodes in capture order.
   */
  allEpisodes(): readonly EpisodeRecord[] {
    return this.episodes
  }

  /**
   * Read the user-selected extraction model route persisted in the snapshot.
   * @returns the selected provider/model pair, or undefined when automatic.
   */
  preferredRoute(): { readonly provider: string; readonly model: string } | undefined {
    return this.route
  }

  /**
   * Persist or clear the user-selected extraction model route.
   * @param route - explicit provider/model pair, or undefined to follow automatic inheritance.
   */
  async setPreferredRoute(route: { readonly provider: string; readonly model: string } | undefined): Promise<void> {
    const previous = this.route
    this.route = route
    try {
      await this.commit()
    } catch (error: unknown) {
      this.route = previous
      throw error
    }
  }

  /**
   * Replace one record and persist.
   * @param record - the complete record to store.
   * @returns fulfillment after the snapshot is durable.
   */
  async putRecord(record: MemoryRecord): Promise<void> {
    const previous = [...this.records]
    const index = this.records.findIndex(entry => entry.id === record.id)
    if (index === -1) this.records.push(record)
    else this.records[index] = record
    this.evict(record.workspace)
    try {
      await this.commit()
    } catch (error: unknown) {
      this.records = previous
      throw error
    }
  }

  /**
   * Apply several record changes in one durable write.
   * @param changes - records to insert or replace, matched by id.
   * @returns fulfillment after the snapshot is durable.
   */
  async putRecords(changes: readonly MemoryRecord[]): Promise<void> {
    const previous = [...this.records]
    for (const record of changes) {
      const index = this.records.findIndex(entry => entry.id === record.id)
      if (index === -1) this.records.push(record)
      else this.records[index] = record
    }
    for (const workspace of new Set(changes.map(record => record.workspace))) this.evict(workspace)
    try {
      await this.commit()
    } catch (error: unknown) {
      this.records = previous
      throw error
    }
  }

  /**
   * Remove one record permanently.
   * @param id - record id to remove.
   * @returns whether a record was removed.
   */
  async deleteRecord(id: string): Promise<boolean> {
    const previous = [...this.records]
    const before = this.records.length
    this.records = this.records.filter(record => record.id !== id)
    if (this.records.length === before) return false
    try {
      await this.commit()
    } catch (error: unknown) {
      this.records = previous
      throw error
    }
    return true
  }

  /**
   * Remove every record, optionally for one workspace.
   * @param workspace - workspace root to clear; omission clears every workspace.
   * @returns the removed count.
   */
  async deleteAll(workspace?: string): Promise<number> {
    const previous = [...this.records]
    const before = this.records.length
    this.records = workspace === undefined ? [] : this.records.filter(record => record.workspace !== workspace)
    const removed = before - this.records.length
    if (removed > 0) {
      try {
        await this.commit()
      } catch (error: unknown) {
        this.records = previous
        throw error
      }
    }
    return removed
  }

  /**
   * Append a captured episode, dropping the oldest once the bound is exceeded.
   * @param episode - episode to append.
   * @param retain - maximum episodes kept.
   * @returns fulfillment after the snapshot is durable.
   */
  async appendEpisode(episode: EpisodeRecord, retain: number): Promise<void> {
    const previous = [...this.episodes]
    const existing = this.episodes.findIndex(entry => entry.id === episode.id)
    if (existing === -1) this.episodes.push(episode)
    else this.episodes[existing] = episode
    let overflow = this.episodes.length - retain
    if (overflow > 0) {
      const drop = new Set<string>()
      for (const entry of this.episodes) {
        if (overflow <= 0) break
        if (entry.extraction.status === 'done' || entry.extraction.status === 'skipped') {
          drop.add(entry.id)
          overflow -= 1
        }
      }
      if (drop.size > 0) this.episodes = this.episodes.filter(entry => !drop.has(entry.id))
      if (overflow > 0) {
        const dropped = this.episodes.slice(0, overflow)
        this.episodes = this.episodes.slice(overflow)
        this.options.warn(`memory: dropped ${String(dropped.length)} episode(s) to stay within ${String(retain)}`)
      }
    }
    try {
      await this.commit()
    } catch (error: unknown) {
      this.episodes = previous
      throw error
    }
  }

  /**
   * Replace one episode, matched by id.
   * @param episode - the complete episode to store.
   * @returns fulfillment after the snapshot is durable.
   */
  async putEpisode(episode: EpisodeRecord): Promise<void> {
    const previous = [...this.episodes]
    const index = this.episodes.findIndex(entry => entry.id === episode.id)
    if (index === -1) this.episodes.push(episode)
    else this.episodes[index] = episode
    try {
      await this.commit()
    } catch (error: unknown) {
      this.episodes = previous
      throw error
    }
  }

  /**
   * Replace or insert multiple episodes in one durable write.
   * @param episodes - episodes matched by id.
   * @returns fulfillment after the snapshot is durable.
   */
  async putEpisodes(episodes: readonly EpisodeRecord[]): Promise<void> {
    if (episodes.length === 0) return
    const previous = [...this.episodes]
    for (const episode of episodes) {
      const index = this.episodes.findIndex(entry => entry.id === episode.id)
      if (index === -1) this.episodes.push(episode)
      else this.episodes[index] = episode
    }
    try {
      await this.commit()
    } catch (error: unknown) {
      this.episodes = previous
      throw error
    }
  }

  /**
   * Drop the oldest settled episodes beyond the retained bound.
   * @param retain - how many settled episodes to keep.
   * @returns the number of dropped episodes.
   */
  async pruneEpisodes(retain: number): Promise<number> {
    const previous = [...this.episodes]
    const settled = this.episodes.filter(episode => episode.extraction.status === 'done'
      || episode.extraction.status === 'skipped')
    if (settled.length <= retain) return 0
    const drop = new Set(settled.slice(0, settled.length - retain).map(episode => episode.id))
    this.episodes = this.episodes.filter(episode => !drop.has(episode.id))
    try {
      await this.commit()
    } catch (error: unknown) {
      this.episodes = previous
      throw error
    }
    return drop.size
  }

  /**
   * Evict the oldest records of one workspace once it exceeds the bound.
   * Global records are bounded only by the snapshot's own size.
   * @param workspace - workspace the bound applies to.
   */
  private evict(workspace: string | undefined): void {
    if (workspace === undefined) return
    const scoped = this.records.filter(record => record.workspace === workspace)
    const overflow = scoped.length - this.options.maxRecords
    if (overflow <= 0) return
    const evicted = new Set(scoped
      .toSorted((left, right) => {
        const leftSuperseded = left.validUntil !== undefined ? 0 : 1
        const rightSuperseded = right.validUntil !== undefined ? 0 : 1
        if (leftSuperseded !== rightSuperseded) return leftSuperseded - rightSuperseded
        return left.createdAt - right.createdAt
      })
      .slice(0, overflow)
      .map(record => record.id))
    this.records = this.records.filter(record => !evicted.has(record.id))
    this.options.warn(`memory: evicted ${String(evicted.size)} record(s) from "${workspace}" to stay within ${String(this.options.maxRecords)}`)
  }

  /**
   * Read aggregate counters for the Settings page.
   * @returns record, episode, per-layer, and pending counts.
   */
  stats(): MemoryStats {
    const byLayer = emptyLayerCounts()
    let updatedAt: number | undefined
    for (const record of this.records) {
      byLayer[record.layer] += 1
      updatedAt = updatedAt === undefined ? record.updatedAt : Math.max(updatedAt, record.updatedAt)
    }
    return {
      records: this.records.length,
      episodes: this.episodes.length,
      byLayer,
      pendingEpisodes: this.episodes.filter(episode => episode.extraction.status === 'pending'
        || episode.extraction.status === 'running').length,
      ...updatedAt === undefined ? {} : { updatedAt },
    }
  }
}
