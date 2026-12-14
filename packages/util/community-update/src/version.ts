/** SemVer and GitHub Release asset URL helpers for community DSH bundles. */

/** Parsed SemVer 2.0 tuple with numeric core and optional prerelease segments. */
export interface ParsedSemver {
  readonly major: number
  readonly minor: number
  readonly patch: number
  readonly prerelease: readonly (number | string)[]
}

const SEMVER_RE = new RegExp(
  '^v?(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)'
  + '(?:-([0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*))?'
  + '(?:\\+[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?$',
)

/**
 * Parse one strict semantic version string (with optional leading `v`).
 * @param raw - raw version text.
 * @returns parsed version fields, or `undefined` when invalid.
 */
export function parseSemver(raw: string): ParsedSemver | undefined {
  const match = SEMVER_RE.exec(raw.trim())
  if (match === null) return undefined
  const prerelease = match[4] === undefined
    ? []
    : match[4].split('.').map(part => (/^\d+$/.test(part) ? Number(part) : part))
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease,
  }
}

/**
 * Compare two SemVer 2.0 versions (`> 0` when `left` is newer than `right`).
 * @param left - candidate version.
 * @param right - baseline version.
 * @returns `-1`, `0`, or `1` per SemVer precedence, or `0` if either is invalid.
 */
export function compareSemver(left: string, right: string): number {
  const a = parseSemver(left)
  const b = parseSemver(right)
  if (a === undefined || b === undefined) return 0
  if (a.major !== b.major) return a.major > b.major ? 1 : -1
  if (a.minor !== b.minor) return a.minor > b.minor ? 1 : -1
  if (a.patch !== b.patch) return a.patch > b.patch ? 1 : -1
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0
  if (a.prerelease.length === 0) return 1
  if (b.prerelease.length === 0) return -1
  const len = Math.max(a.prerelease.length, b.prerelease.length)
  for (let i = 0; i < len; i++) {
    const segA = a.prerelease[i]
    const segB = b.prerelease[i]
    if (segA === undefined) return -1
    if (segB === undefined) return 1
    if (segA === segB) continue
    if (typeof segA === 'number' && typeof segB === 'number') return segA > segB ? 1 : -1
    if (typeof segA === 'number') return -1
    if (typeof segB === 'number') return 1
    return segA > segB ? 1 : -1
  }
  return 0
}

/**
 * Extract the semantic version from an archive filename matching `<assetPrefix><version>.tgz`.
 * @param filename - archive file basename.
 * @param assetPrefix - package tarball prefix including trailing `-`.
 * @returns semantic version string, or `undefined` when malformed.
 */
export function parseReleaseAssetVersion(filename: string, assetPrefix: string): string | undefined {
  if (!filename.startsWith(assetPrefix) || !filename.endsWith('.tgz')) return undefined
  const version = filename.slice(assetPrefix.length, -'.tgz'.length)
  return parseSemver(version) === undefined ? undefined : version
}

/**
 * Verify that an update tarball URL points strictly to a GitHub Release archive of `repo`.
 * @param candidate - URL to inspect.
 * @param repo - GitHub `owner/name` slug.
 * @param assetPrefix - expected archive prefix including trailing `-`.
 * @returns true when the URL is safe to hand to `pluginManager.installBundle`.
 */
export function isAllowedReleaseTarballUrl(candidate: string, repo: string, assetPrefix: string): boolean {
  let parsed: URL
  try {
    parsed = new URL(candidate)
  } catch {
    return false
  }
  if (parsed.protocol !== 'https:' || parsed.hostname !== 'github.com') return false
  if (parsed.username !== '' || parsed.password !== '' || parsed.search !== '' || parsed.hash !== '') return false
  const expectedPrefix = `/${repo}/releases/download/`
  if (!parsed.pathname.startsWith(expectedPrefix)) return false
  const rest = parsed.pathname.slice(expectedPrefix.length)
  const segments = rest.split('/')
  if (segments.length !== 2) return false
  const [tag, file] = segments
  if (tag === undefined || tag === '' || tag === '.' || tag === '..' || file === undefined) return false
  return parseReleaseAssetVersion(file, assetPrefix) !== undefined
}

/** Candidate entry extracted from Release API or README fallback. */
export interface ParsedReleaseCandidate {
  readonly releaseTag: string
  readonly version: string
  readonly tarballUrl: string
  readonly releasePageUrl: string
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Extract the newest matching Release download URL from README markdown.
 * @param markdown - README contents.
 * @param repo - GitHub `owner/name` slug.
 * @param assetPrefix - archive prefix including trailing `-`.
 * @returns best parsed candidate, or `undefined` when none match.
 */
export function parseReadmeReleaseEntry(
  markdown: string,
  repo: string,
  assetPrefix: string,
): ParsedReleaseCandidate | undefined {
  const pattern = new RegExp(
    `https://github\\.com/${escapeRegExp(repo)}/releases/download/([^/\\s<>)]+)/(${escapeRegExp(assetPrefix)}[^/\\s<>)]+\\.tgz)`,
    'g',
  )
  let best: ParsedReleaseCandidate | undefined
  for (const match of markdown.matchAll(pattern)) {
    const tarballUrl = match[0]
    const releaseTag = match[1]
    const filename = match[2]
    if (releaseTag === undefined || filename === undefined) continue
    if (!isAllowedReleaseTarballUrl(tarballUrl, repo, assetPrefix)) continue
    const version = parseReleaseAssetVersion(filename, assetPrefix)
    if (version === undefined) continue
    const candidate: ParsedReleaseCandidate = {
      releaseTag,
      version,
      tarballUrl,
      releasePageUrl: `https://github.com/${repo}/releases/tag/${encodeURIComponent(releaseTag)}`,
    }
    if (best === undefined || compareSemver(candidate.version, best.version) > 0) {
      best = candidate
    }
  }
  return best
}
