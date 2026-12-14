/** Release lookup and uninstall-then-reinstall orchestration for community bundles. */
import type { Context } from '@deepseek-ai/cordis'
import {
  compareSemver,
  isAllowedReleaseTarballUrl,
  parseReadmeReleaseEntry,
  parseReleaseAssetVersion,
  type ParsedReleaseCandidate,
} from './version.ts'

/** Default GitHub repository hosting the community bundle releases. */
export const DEFAULT_COMMUNITY_REPO = 'eiritsu/DeepSeek-Harness-plugins'

/** Minimal host/remote error object returned by PluginManager mutations. */
export interface PluginManagerErrorLike {
  readonly code?: string
  readonly diagnostic?: string
  readonly message?: string
}

/** Subset of `PluginManager` `ChangeResult` fields observed during updates. */
export interface PluginManagerChangeLike {
  readonly changed?: boolean
  readonly application?: string
  readonly error?: PluginManagerErrorLike
}

/** Minimal bundle inventory item returned by `pluginManager.listBundles`. */
export interface PluginManagerBundleLike {
  readonly name: string
  readonly version?: string
  readonly installed?: boolean
  readonly availability?: string
  readonly enabled?: boolean
  readonly source?: string
}

/** Gateway unary call envelope (`{ ok: true, value }` or `{ ok: false, error }`). */
export type RemoteEnvelope<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: { readonly message?: string; readonly code?: string } }

/** Minimal `ctx.root.get('remote.pluginManager')` surface required for self-update. */
export interface PluginManagerClientFace {
  listBundles?(): Promise<RemoteEnvelope<readonly PluginManagerBundleLike[]>>
  removeBundle?(name: string): Promise<RemoteEnvelope<PluginManagerChangeLike>>
  installBundle?(
    spec: string,
    options?: { readonly enabled?: boolean; readonly requestId?: string },
  ): Promise<RemoteEnvelope<PluginManagerChangeLike>>
  setBundleEnabled?(name: string, enabled: boolean): Promise<RemoteEnvelope<PluginManagerChangeLike>>
}

/** Descriptor supplied by each community bundle when mounting self-update controls. */
export interface CommunityUpdateSpec {
  /** npm package name, e.g. `@deepseek-ai/dsh-tools-connections`. */
  readonly packageName: string
  /** Version baked into the running client bundle. */
  readonly currentVersion: string
  /** Tarball filename prefix including trailing `-`, e.g. `deepseek-ai-dsh-tools-connections-`. */
  readonly assetPrefix: string
  /** Unique locale namespace for this plugin's update copy. */
  readonly localeNamespace: string
  /** GitHub `owner/name` repository (default `eiritsu/DeepSeek-Harness-plugins`). */
  readonly repo?: string
}

/** Discovered GitHub Release target for the bundle. */
export interface CommunityUpdateRelease extends ParsedReleaseCandidate {
  readonly publishedAt?: string
  readonly updateAvailable: boolean
  readonly sourceDiffers: boolean
}

/** Execution stage stored across transient unmount/remount cycles. */
export type CommunityUpdatePhase =
  | 'idle'
  | 'checking'
  | 'removing'
  | 'installing'
  | 'done'
  | 'restart-required'
  | 'failed'

/** Persisted per-package update status read back after HMR reloads the bundle. */
export interface CommunityUpdateStatus {
  readonly phase: CommunityUpdatePhase
  readonly fromVersion: string
  readonly toVersion?: string
  readonly releaseTag?: string
  readonly tarballUrl?: string
  readonly rolledBack?: boolean
  readonly error?: string
  readonly updatedAt: number
}

/** Snapshot exposed to React UI subscribers. */
export interface CommunityUpdateSnapshot {
  readonly checking: boolean
  readonly busy: boolean
  readonly installedSource?: string | undefined
  readonly release?: CommunityUpdateRelease | undefined
  readonly checkError?: string | undefined
  readonly status: CommunityUpdateStatus
}

interface GitHubReleaseAsset {
  readonly name?: unknown
  readonly browser_download_url?: unknown
}

interface GitHubReleaseEntry {
  readonly draft?: unknown
  readonly tag_name?: unknown
  readonly html_url?: unknown
  readonly published_at?: unknown
  readonly assets?: unknown
}

const STORAGE_PREFIX = 'dsh-community-update:'
const EVENT_NAME = 'dsh-community-update'
const STATUS_TTL_MS = 15 * 60_000
const CHECK_CACHE_TTL_MS = 5 * 60_000
const LIST_BUNDLES_TIMEOUT_MS = 3_000
const API_FETCH_TIMEOUT_MS = 6_000
const README_FETCH_TIMEOUT_MS = 5_000
const checkCache = new Map<string, { readonly release: CommunityUpdateRelease | undefined; readonly checkedAt: number }>()

async function withTimeout<T>(work: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => { reject(new Error(`${label} timed out after ${String(timeoutMs)}ms`)) }, timeoutMs)
      }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

async function fetchWithTimeout(
  fetcher: typeof fetch,
  url: string,
  init: RequestInit | undefined,
  timeoutMs: number,
  label: string,
): Promise<Response> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const requestInit: RequestInit = {
      ...init,
      cache: 'no-store',
      signal: controller.signal,
    }
    return await Promise.race([
      fetcher(url, requestInit),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          const error = new Error(`${label} timed out after ${String(timeoutMs)}ms`)
          controller.abort(error)
          reject(error)
        }, timeoutMs)
      }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

function storageKey(packageName: string): string {
  return `${STORAGE_PREFIX}${packageName}`
}

function nowMs(): number {
  return Date.now()
}

function emptyStatus(currentVersion: string): CommunityUpdateStatus {
  return { phase: 'idle', fromVersion: currentVersion, updatedAt: nowMs() }
}

/**
 * Read any recent persisted self-update status from `sessionStorage`.
 * @param packageName - bundle package name.
 * @param currentVersion - version currently running in the browser.
 * @returns recent status, or an idle status when absent/expired.
 */
export function readPersistedUpdateStatus(packageName: string, currentVersion: string): CommunityUpdateStatus {
  if (typeof window === 'undefined') return emptyStatus(currentVersion)
  try {
    const raw = window.sessionStorage.getItem(storageKey(packageName))
    if (raw === null) return emptyStatus(currentVersion)
    const parsed = JSON.parse(raw) as Partial<CommunityUpdateStatus>
    if (typeof parsed.phase !== 'string' || typeof parsed.updatedAt !== 'number') {
      return emptyStatus(currentVersion)
    }
    if (nowMs() - parsed.updatedAt > STATUS_TTL_MS) {
      window.sessionStorage.removeItem(storageKey(packageName))
      return emptyStatus(currentVersion)
    }
    return {
      phase: parsed.phase,
      fromVersion: typeof parsed.fromVersion === 'string' ? parsed.fromVersion : currentVersion,
      ...(typeof parsed.toVersion === 'string' ? { toVersion: parsed.toVersion } : {}),
      ...(typeof parsed.releaseTag === 'string' ? { releaseTag: parsed.releaseTag } : {}),
      ...(typeof parsed.tarballUrl === 'string' ? { tarballUrl: parsed.tarballUrl } : {}),
      ...(parsed.rolledBack === true ? { rolledBack: true } : {}),
      ...(typeof parsed.error === 'string' ? { error: parsed.error } : {}),
      updatedAt: parsed.updatedAt,
    }
  } catch {
    return emptyStatus(currentVersion)
  }
}

/**
 * Persist status to `sessionStorage` and notify live listeners across bundle reloads.
 * @param packageName - bundle package name.
 * @param status - next status snapshot (or `undefined` to clear).
 */
export function writePersistedUpdateStatus(packageName: string, status: CommunityUpdateStatus | undefined): void {
  if (typeof window === 'undefined') return
  try {
    if (status === undefined) window.sessionStorage.removeItem(storageKey(packageName))
    else window.sessionStorage.setItem(storageKey(packageName), JSON.stringify(status))
    window.dispatchEvent(new CustomEvent(EVENT_NAME, { detail: { packageName } }))
  } catch {
    // Ignore storage quota or sandbox restrictions.
  }
}

function selectNewestCandidate(
  releases: readonly GitHubReleaseEntry[],
  repo: string,
  assetPrefix: string,
): (ParsedReleaseCandidate & { readonly publishedAt?: string }) | undefined {
  let best: (ParsedReleaseCandidate & { readonly publishedAt?: string }) | undefined
  for (const release of releases) {
    if (release.draft === true || typeof release.tag_name !== 'string' || !Array.isArray(release.assets)) continue
    for (const rawAsset of release.assets as readonly GitHubReleaseAsset[]) {
      if (typeof rawAsset.name !== 'string' || typeof rawAsset.browser_download_url !== 'string') continue
      if (!isAllowedReleaseTarballUrl(rawAsset.browser_download_url, repo, assetPrefix)) continue
      const version = parseReleaseAssetVersion(rawAsset.name, assetPrefix)
      if (version === undefined) continue
      const candidate: ParsedReleaseCandidate & { readonly publishedAt?: string } = {
        releaseTag: release.tag_name,
        version,
        tarballUrl: rawAsset.browser_download_url,
        releasePageUrl: typeof release.html_url === 'string'
          ? release.html_url
          : `https://github.com/${repo}/releases/tag/${encodeURIComponent(release.tag_name)}`,
        ...(typeof release.published_at === 'string' ? { publishedAt: release.published_at } : {}),
      }
      if (best === undefined) {
        best = candidate
        continue
      }
      const versionCmp = compareSemver(candidate.version, best.version)
      if (versionCmp > 0 || (versionCmp === 0 && (candidate.publishedAt ?? '') > (best.publishedAt ?? ''))) {
        best = candidate
      }
    }
  }
  return best
}

function finalizeCandidate(
  candidate: ParsedReleaseCandidate & { readonly publishedAt?: string },
  currentVersion: string,
  installedSource: string | undefined,
): CommunityUpdateRelease {
  return {
    ...candidate,
    updateAvailable: compareSemver(candidate.version, currentVersion) > 0,
    sourceDiffers: installedSource !== undefined && installedSource !== candidate.tarballUrl,
  }
}

/**
 * Query GitHub Releases (with README fallback) for the newest archive of `spec`.
 * @param spec - bundle update metadata.
 * @param installedSource - currently installed source string if known.
 * @param fetcher - fetch implementation (injectable for tests).
 * @returns matching release details, or `undefined` when no release matches.
 */
export async function checkCommunityReleaseUpdate(
  spec: CommunityUpdateSpec,
  installedSource?: string,
  fetcher: typeof fetch = fetch,
): Promise<CommunityUpdateRelease | undefined> {
  const repo = spec.repo ?? DEFAULT_COMMUNITY_REPO
  let apiError: Error | undefined
  try {
    const response = await fetchWithTimeout(
      fetcher,
      `https://api.github.com/repos/${repo}/releases?per_page=15`,
      { headers: { accept: 'application/vnd.github+json' } },
      API_FETCH_TIMEOUT_MS,
      'GitHub Releases API',
    )
    if (!response.ok) {
      apiError = new Error(`GitHub Releases API returned HTTP ${response.status}`)
    } else {
      const payload = (await withTimeout(response.json() as Promise<unknown>, API_FETCH_TIMEOUT_MS, 'GitHub Releases JSON'))
      if (Array.isArray(payload)) {
        const picked = selectNewestCandidate(payload as readonly GitHubReleaseEntry[], repo, spec.assetPrefix)
        if (picked !== undefined) return finalizeCandidate(picked, spec.currentVersion, installedSource)
      }
    }
  } catch (error: unknown) {
    apiError = error instanceof Error ? error : new Error(String(error))
  }

  for (const fallbackUrl of [
    `https://raw.githubusercontent.com/${repo}/main/README.md`,
    `https://cdn.jsdelivr.net/gh/${repo}@main/README.md`,
  ]) {
    try {
      const readmeResponse = await fetchWithTimeout(fetcher, fallbackUrl, undefined, README_FETCH_TIMEOUT_MS, 'Release index mirror')
      if (readmeResponse.ok) {
        const readme = await withTimeout(readmeResponse.text(), README_FETCH_TIMEOUT_MS, 'Release index text')
        const parsed = parseReadmeReleaseEntry(readme, repo, spec.assetPrefix)
        if (parsed !== undefined) return finalizeCandidate(parsed, spec.currentVersion, installedSource)
      } else if (apiError === undefined) {
        apiError = new Error(`Release fallback returned HTTP ${readmeResponse.status}`)
      }
    } catch (error: unknown) {
      if (apiError === undefined) apiError = error instanceof Error ? error : new Error(String(error))
    }
  }

  if (apiError !== undefined) throw apiError
  return undefined
}

function envelopeErrorMessage(envelope: RemoteEnvelope<PluginManagerChangeLike>, fallback: string): string {
  if (!envelope.ok) return envelope.error.message ?? envelope.error.code ?? fallback
  return envelope.value.error?.diagnostic ?? envelope.value.error?.message ?? envelope.value.error?.code ?? fallback
}

function nextRequestId(): string {
  if (typeof globalThis.crypto.randomUUID === 'function') return globalThis.crypto.randomUUID()
  return `dsh-update-${Date.now()}-${Math.random().toString(16).slice(2)}`
}

/**
 * Automatically uninstall the running bundle and install the target Release archive, rolling back on failure.
 * @param pluginManager - persistent `ctx.root.get('remote.pluginManager')` proxy.
 * @param spec - bundle identity and repository settings.
 * @param target - validated release archive to install.
 * @returns final persisted status after uninstall + install + optional rollback.
 */
export async function runAutoUninstallInstall(
  pluginManager: PluginManagerClientFace,
  spec: CommunityUpdateSpec,
  target: Pick<CommunityUpdateRelease, 'tarballUrl' | 'version' | 'releaseTag'>,
): Promise<CommunityUpdateStatus> {
  const repo = spec.repo ?? DEFAULT_COMMUNITY_REPO
  if (!isAllowedReleaseTarballUrl(target.tarballUrl, repo, spec.assetPrefix)) {
    const invalid: CommunityUpdateStatus = {
      phase: 'failed',
      fromVersion: spec.currentVersion,
      toVersion: target.version,
      releaseTag: target.releaseTag,
      error: 'Refused untrusted update tarball URL',
      updatedAt: nowMs(),
    }
    writePersistedUpdateStatus(spec.packageName, invalid)
    return invalid
  }
  if (!pluginManager.removeBundle || !pluginManager.installBundle) {
    const unavailable: CommunityUpdateStatus = {
      phase: 'failed',
      fromVersion: spec.currentVersion,
      toVersion: target.version,
      releaseTag: target.releaseTag,
      error: 'PluginManager remote service is unavailable',
      updatedAt: nowMs(),
    }
    writePersistedUpdateStatus(spec.packageName, unavailable)
    return unavailable
  }

  let wasEnabled = true
  let previousSource: string | undefined
  if (pluginManager.listBundles) {
    try {
      const listed = await withTimeout(pluginManager.listBundles(), LIST_BUNDLES_TIMEOUT_MS, 'pluginManager.listBundles')
      if (listed.ok) {
        const entry = listed.value.find(item => item.name === spec.packageName)
        if (entry !== undefined) {
          if (entry.enabled !== undefined) wasEnabled = entry.enabled
          if (entry.installed === true && entry.availability !== 'installation') previousSource = entry.source
        }
      }
    } catch {
      // Proceed with default enabled=true when pre-listing is unsupported.
    }
  }

  writePersistedUpdateStatus(spec.packageName, {
    phase: 'removing',
    fromVersion: spec.currentVersion,
    toVersion: target.version,
    releaseTag: target.releaseTag,
    tarballUrl: target.tarballUrl,
    updatedAt: nowMs(),
  })

  let removedOk = false
  let removedSkippedForNoHmr = false
  try {
    const removed = await pluginManager.removeBundle(spec.packageName)
    if (!removed.ok) {
      const failed: CommunityUpdateStatus = {
        phase: 'failed',
        fromVersion: spec.currentVersion,
        toVersion: target.version,
        releaseTag: target.releaseTag,
        error: envelopeErrorMessage(removed, 'Failed to uninstall existing plugin'),
        updatedAt: nowMs(),
      }
      writePersistedUpdateStatus(spec.packageName, failed)
      return failed
    }
    if (removed.value.application === 'failed') {
      if (removed.value.error?.code === 'stop-profile') {
        removedSkippedForNoHmr = true
      } else {
        const failed: CommunityUpdateStatus = {
          phase: 'failed',
          fromVersion: spec.currentVersion,
          toVersion: target.version,
          releaseTag: target.releaseTag,
          error: envelopeErrorMessage(removed, 'Failed to uninstall existing plugin'),
          updatedAt: nowMs(),
        }
        writePersistedUpdateStatus(spec.packageName, failed)
        return failed
      }
    }
    removedOk = !removedSkippedForNoHmr
  } catch (error: unknown) {
    const failed: CommunityUpdateStatus = {
      phase: 'failed',
      fromVersion: spec.currentVersion,
      toVersion: target.version,
      releaseTag: target.releaseTag,
      error: error instanceof Error ? error.message : String(error),
      updatedAt: nowMs(),
    }
    writePersistedUpdateStatus(spec.packageName, failed)
    return failed
  }

  writePersistedUpdateStatus(spec.packageName, {
    phase: 'installing',
    fromVersion: spec.currentVersion,
    toVersion: target.version,
    releaseTag: target.releaseTag,
    tarballUrl: target.tarballUrl,
    updatedAt: nowMs(),
  })

  let installed: RemoteEnvelope<PluginManagerChangeLike>
  try {
    installed = await pluginManager.installBundle(target.tarballUrl, {
      enabled: wasEnabled,
      requestId: nextRequestId(),
    })
  } catch (error: unknown) {
    installed = { ok: false, error: { message: error instanceof Error ? error.message : String(error) } }
  }

  if (!installed.ok || installed.value.application === 'failed' || installed.value.application === 'cancelled') {
    let rolledBack = false
    if (removedOk && previousSource !== undefined) {
      try {
        const restored = await pluginManager.installBundle(previousSource, { enabled: wasEnabled, requestId: nextRequestId() })
        rolledBack = restored.ok && restored.value.application !== 'failed' && restored.value.application !== 'cancelled'
      } catch {
        rolledBack = false
      }
    }
    const failed: CommunityUpdateStatus = {
      phase: 'failed',
      fromVersion: spec.currentVersion,
      toVersion: target.version,
      releaseTag: target.releaseTag,
      ...(rolledBack ? { rolledBack: true } : {}),
      error: envelopeErrorMessage(installed, 'Failed to install updated plugin archive'),
      updatedAt: nowMs(),
    }
    writePersistedUpdateStatus(spec.packageName, failed)
    return failed
  }

  if (wasEnabled && installed.value.application !== 'restart-required' && pluginManager.setBundleEnabled) {
    try {
      await pluginManager.setBundleEnabled(spec.packageName, true)
    } catch {
      // installBundle already requested enabled: true.
    }
  }

  const finalStatus: CommunityUpdateStatus = {
    phase: installed.value.application === 'restart-required' || removedSkippedForNoHmr ? 'restart-required' : 'done',
    fromVersion: spec.currentVersion,
    toVersion: target.version,
    releaseTag: target.releaseTag,
    tarballUrl: target.tarballUrl,
    updatedAt: nowMs(),
  }
  writePersistedUpdateStatus(spec.packageName, finalStatus)
  return finalStatus
}

/** Reactive store driving the Plugins detail UI for one community bundle. */
export interface CommunityUpdateController {
  getSnapshot(): CommunityUpdateSnapshot
  subscribe(listener: () => void): () => void
  ensureChecked(): void
  check(force?: boolean): Promise<void>
  applyUpdate(): Promise<void>
  dismissStatus(): void
  dispose(): void
}

/**
 * Create a self-update controller backed by `ctx.root.get('remote.pluginManager')`.
 * @param ctx - plugin browser context.
 * @param spec - bundle metadata.
 * @param fetcher - optional fetch implementation for tests.
 * @returns store and action controller.
 */
export function createCommunityUpdateController(
  ctx: Context,
  spec: CommunityUpdateSpec,
  fetcher: typeof fetch = fetch,
): CommunityUpdateController {
  const initialStatus = readPersistedUpdateStatus(spec.packageName, spec.currentVersion)
  let snapshot: CommunityUpdateSnapshot = {
    checking: false,
    busy: initialStatus.phase === 'removing' || initialStatus.phase === 'installing',
    status: initialStatus,
  }
  const listeners = new Set<() => void>()
  let disposed = false
  let inFlightCheck: Promise<void> | undefined

  const emit = (): void => {
    for (const listener of listeners) listener()
  }

  const patch = (next: Partial<CommunityUpdateSnapshot>): void => {
    if (disposed) return
    snapshot = { ...snapshot, ...next }
    emit()
  }

  const resolveManager = (): PluginManagerClientFace | undefined => {
    const get = (ctx as { get?: (name: string) => unknown }).get
    if (typeof get !== 'function') return undefined
    const direct = get.call(ctx, 'remote.pluginManager') as PluginManagerClientFace | undefined
    if (direct !== undefined) return direct
    const remote = get.call(ctx, 'remote') as { readonly pluginManager?: PluginManagerClientFace } | undefined
    return remote?.pluginManager
  }

  const syncFromStorage = (): void => {
    const status = readPersistedUpdateStatus(spec.packageName, spec.currentVersion)
    const busy = status.phase === 'removing' || status.phase === 'installing'
    patch({ status, busy })
  }

  const onWindowEvent = (event: Event): void => {
    const detail = (event as CustomEvent<{ packageName?: string } | null | undefined>).detail
    if (detail?.packageName === spec.packageName) syncFromStorage()
  }
  if (typeof window !== 'undefined') window.addEventListener(EVENT_NAME, onWindowEvent)

  const check = (force = false): Promise<void> => {
    if (disposed) return Promise.resolve()
    if (inFlightCheck !== undefined) return inFlightCheck
    const cached = checkCache.get(spec.packageName)
    if (!force && cached !== undefined && nowMs() - cached.checkedAt < CHECK_CACHE_TTL_MS) {
      if (snapshot.release !== cached.release || snapshot.checking) {
        patch({ checking: false, release: cached.release })
      }
      return Promise.resolve()
    }
    const run = (async () => {
      patch({ checking: true, checkError: undefined })
      let installedSource = snapshot.installedSource
      try {
        const manager = resolveManager()
        if (manager?.listBundles) {
          try {
            const listed = await withTimeout(manager.listBundles(), LIST_BUNDLES_TIMEOUT_MS, 'pluginManager.listBundles')
            if (listed.ok) {
              installedSource = listed.value.find(item => item.name === spec.packageName)?.source
            }
          } catch {
            // Keep previously observed source when unavailable or slow.
          }
        }
        const release = await checkCommunityReleaseUpdate(spec, installedSource, fetcher)
        checkCache.set(spec.packageName, { release, checkedAt: nowMs() })
        patch({ checking: false, release, ...(installedSource === undefined ? {} : { installedSource }) })
      } catch (error: unknown) {
        patch({
          checking: false,
          checkError: error instanceof Error ? error.message : String(error),
          ...(installedSource === undefined ? {} : { installedSource }),
        })
      } finally {
        inFlightCheck = undefined
        if (snapshot.checking) patch({ checking: false })
      }
    })()
    inFlightCheck = run
    return run
  }

  const applyUpdate = async (): Promise<void> => {
    if (snapshot.busy) return
    const manager = resolveManager()
    if (manager === undefined) {
      const failed: CommunityUpdateStatus = {
        phase: 'failed',
        fromVersion: spec.currentVersion,
        error: 'PluginManager remote service is unavailable',
        updatedAt: nowMs(),
      }
      writePersistedUpdateStatus(spec.packageName, failed)
      patch({ status: failed })
      return
    }
    let target = snapshot.release
    if (target === undefined) {
      await check(true)
      target = snapshot.release
    }
    if (target === undefined) return
    // Run detached from component unmount so removal reload never aborts installBundle.
    void runAutoUninstallInstall(manager, spec, target)
  }

  return {
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    ensureChecked: () => {
      if (!snapshot.checking && snapshot.release === undefined && snapshot.checkError === undefined) {
        void check(false)
      }
    },
    check,
    applyUpdate,
    dismissStatus: () => {
      writePersistedUpdateStatus(spec.packageName, undefined)
      patch({ status: emptyStatus(spec.currentVersion), busy: false })
    },
    dispose: () => {
      disposed = true
      if (typeof window !== 'undefined') window.removeEventListener(EVENT_NAME, onWindowEvent)
      listeners.clear()
    },
  }
}
