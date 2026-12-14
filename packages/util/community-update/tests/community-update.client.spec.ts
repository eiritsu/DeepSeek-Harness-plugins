// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import {
  checkCommunityReleaseUpdate,
  compareSemver,
  createCommunityUpdateController,
  isAllowedReleaseTarballUrl,
  parseReadmeReleaseEntry,
  parseReleaseAssetVersion,
  registerCommunitySelfUpdate,
  runAutoUninstallInstall,
  type CommunityUpdateSpec,
  type PluginManagerClientFace,
} from '../src/index.ts'

const SPEC: CommunityUpdateSpec = {
  packageName: '@deepseek-ai/dsh-tools-connections',
  currentVersion: '0.2.3-alpha.4',
  assetPrefix: 'deepseek-ai-dsh-tools-connections-',
  localeNamespace: 'communityUpdate.toolsConnections',
}

beforeEach(() => {
  window.sessionStorage.clear()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('version and URL guards', () => {
  it('orders SemVer prereleases and releases per SemVer 2.0', () => {
    expect(compareSemver('0.3.0-rc.1', '0.2.3-alpha.4')).toBe(1)
    expect(compareSemver('0.3.0', '0.3.0-rc.1')).toBe(1)
    expect(compareSemver('0.3.0-rc.2', '0.3.0-rc.10')).toBe(-1)
    expect(compareSemver('0.3.0-rc.1', '0.3.0-rc.1')).toBe(0)
  })

  it('accepts only HTTPS GitHub Release tarball URLs matching repo and prefix', () => {
    const valid = 'https://github.com/eiritsu/DeepSeek-Harness-plugins/releases/download/v0.3.0-rc.1.20261214.1/deepseek-ai-dsh-tools-connections-0.3.0-rc.1.tgz'
    expect(isAllowedReleaseTarballUrl(valid, 'eiritsu/DeepSeek-Harness-plugins', SPEC.assetPrefix)).toBe(true)
    expect(parseReleaseAssetVersion('deepseek-ai-dsh-tools-connections-0.3.0-rc.1.tgz', SPEC.assetPrefix)).toBe('0.3.0-rc.1')

    expect(isAllowedReleaseTarballUrl('http://github.com/eiritsu/DeepSeek-Harness-plugins/releases/download/v1/deepseek-ai-dsh-tools-connections-0.3.0-rc.1.tgz', 'eiritsu/DeepSeek-Harness-plugins', SPEC.assetPrefix)).toBe(false)
    expect(isAllowedReleaseTarballUrl('https://evil.example/releases/download/v1/deepseek-ai-dsh-tools-connections-0.3.0-rc.1.tgz', 'eiritsu/DeepSeek-Harness-plugins', SPEC.assetPrefix)).toBe(false)
    expect(isAllowedReleaseTarballUrl('https://github.com/eiritsu/DeepSeek-Harness-plugins/releases/download/v1/other-0.3.0-rc.1.tgz', 'eiritsu/DeepSeek-Harness-plugins', SPEC.assetPrefix)).toBe(false)
  })

  it('extracts newest matching release download URL from README fallback', () => {
    const md = `
| Tools | <https://github.com/eiritsu/DeepSeek-Harness-plugins/releases/download/v0.2.3-alpha.4.20261208.1/deepseek-ai-dsh-tools-connections-0.2.3-alpha.4.tgz> |
| Tools | <https://github.com/eiritsu/DeepSeek-Harness-plugins/releases/download/v0.3.0-rc.1.20261214.1/deepseek-ai-dsh-tools-connections-0.3.0-rc.1.tgz> |
`
    expect(parseReadmeReleaseEntry(md, 'eiritsu/DeepSeek-Harness-plugins', SPEC.assetPrefix)).toEqual({
      releaseTag: 'v0.3.0-rc.1.20261214.1',
      version: '0.3.0-rc.1',
      tarballUrl: 'https://github.com/eiritsu/DeepSeek-Harness-plugins/releases/download/v0.3.0-rc.1.20261214.1/deepseek-ai-dsh-tools-connections-0.3.0-rc.1.tgz',
      releasePageUrl: 'https://github.com/eiritsu/DeepSeek-Harness-plugins/releases/tag/v0.3.0-rc.1.20261214.1',
    })
  })
})

describe('GitHub release lookup and uninstall-reinstall orchestration', () => {
  it('picks the highest non-draft release asset from GitHub API and falls back to README on error', async () => {
    const apiFetch = vi.fn(async () => new Response(JSON.stringify([
      {
        draft: true,
        tag_name: 'v9.9.9',
        assets: [{ name: 'deepseek-ai-dsh-tools-connections-9.9.9.tgz', browser_download_url: 'https://github.com/eiritsu/DeepSeek-Harness-plugins/releases/download/v9.9.9/deepseek-ai-dsh-tools-connections-9.9.9.tgz' }],
      },
      {
        draft: false,
        tag_name: 'v0.3.0-rc.1.20261214.1',
        html_url: 'https://github.com/eiritsu/DeepSeek-Harness-plugins/releases/tag/v0.3.0-rc.1.20261214.1',
        published_at: '2026-12-14T03:00:00Z',
        assets: [{ name: 'deepseek-ai-dsh-tools-connections-0.3.0-rc.1.tgz', browser_download_url: 'https://github.com/eiritsu/DeepSeek-Harness-plugins/releases/download/v0.3.0-rc.1.20261214.1/deepseek-ai-dsh-tools-connections-0.3.0-rc.1.tgz' }],
      },
    ]), { status: 200 }))

    const release = await checkCommunityReleaseUpdate(SPEC, 'file:/tmp/old.tgz', apiFetch)
    expect(release).toMatchObject({
      version: '0.3.0-rc.1',
      releaseTag: 'v0.3.0-rc.1.20261214.1',
      updateAvailable: true,
      sourceDiffers: true,
    })

    const fallbackFetch = vi.fn()
      .mockResolvedValueOnce(new Response('rate limited', { status: 403 }))
      .mockResolvedValueOnce(new Response(
        'https://github.com/eiritsu/DeepSeek-Harness-plugins/releases/download/v0.3.0-rc.1.20261214.1/deepseek-ai-dsh-tools-connections-0.3.0-rc.1.tgz',
        { status: 200 },
      ))
    const fallback = await checkCommunityReleaseUpdate(SPEC, undefined, fallbackFetch)
    expect(fallback?.version).toBe('0.3.0-rc.1')
  })

  it('removes the installed bundle first, installs the new release archive, and preserves enablement', async () => {
    const calls: string[] = []
    const listBundles = vi.fn(async () => {
      calls.push('list')
      return { ok: true as const, value: [{ name: SPEC.packageName, installed: true, availability: 'profile', enabled: true, source: 'file:/tmp/old.tgz' }] }
    })
    const pm: PluginManagerClientFace = {
      listBundles,
      removeBundle: vi.fn(async (name) => {
        calls.push(`remove:${name}`)
        return { ok: true as const, value: { changed: true, application: 'applied' } }
      }),
      installBundle: vi.fn<NonNullable<PluginManagerClientFace['installBundle']>>(async (spec, opts) => {
        calls.push(`install:${spec}:${String(opts?.enabled)}`)
        return { ok: true as const, value: { changed: true, application: 'applied' } }
      }),
      setBundleEnabled: vi.fn(async (name, enabled) => {
        calls.push(`enable:${name}:${String(enabled)}`)
        return { ok: true as const, value: { changed: true, application: 'applied' } }
      }),
    }
    const targetUrl = 'https://github.com/eiritsu/DeepSeek-Harness-plugins/releases/download/v0.3.0-rc.1.20261214.1/deepseek-ai-dsh-tools-connections-0.3.0-rc.1.tgz'
    const result = await runAutoUninstallInstall(pm, SPEC, {
      releaseTag: 'v0.3.0-rc.1.20261214.1',
      version: '0.3.0-rc.1',
      tarballUrl: targetUrl,
    })
    expect(result.phase).toBe('done')
    expect(listBundles).toHaveBeenCalledWith()
    expect(calls).toEqual([
      'list',
      `remove:${SPEC.packageName}`,
      `install:${targetUrl}:true`,
      `enable:${SPEC.packageName}:true`,
    ])
  })

  it('installs over and reports restart-required when HMR refuses removal with stop-profile', async () => {
    const pm: PluginManagerClientFace = {
      listBundles: vi.fn(async () => ({ ok: true as const, value: [{ name: SPEC.packageName, installed: true, availability: 'profile', enabled: true, source: 'file:/tmp/old.tgz' }] })),
      removeBundle: vi.fn(async () => ({ ok: true as const, value: { changed: false, application: 'failed', error: { code: 'stop-profile' } } })),
      installBundle: vi.fn(async () => ({ ok: true as const, value: { changed: true, application: 'restart-required' } })),
    }
    const result = await runAutoUninstallInstall(pm, SPEC, {
      releaseTag: 'v0.3.0-rc.1.20261214.1',
      version: '0.3.0-rc.1',
      tarballUrl: 'https://github.com/eiritsu/DeepSeek-Harness-plugins/releases/download/v0.3.0-rc.1.20261214.1/deepseek-ai-dsh-tools-connections-0.3.0-rc.1.tgz',
    })
    expect(result.phase).toBe('restart-required')
  })

  it('rolls back to previous source when install fails after uninstall', async () => {
    const installCalls: string[] = []
    const pm: PluginManagerClientFace = {
      listBundles: vi.fn(async () => ({ ok: true as const, value: [{ name: SPEC.packageName, installed: true, availability: 'profile', enabled: true, source: 'file:/tmp/prev.tgz' }] })),
      removeBundle: vi.fn(async () => ({ ok: true as const, value: { changed: true, application: 'applied' } })),
      installBundle: vi.fn<NonNullable<PluginManagerClientFace['installBundle']>>(async (spec) => {
        installCalls.push(spec)
        if (installCalls.length === 1) return { ok: true as const, value: { changed: false, application: 'failed', error: { diagnostic: 'network timeout' } } }
        return { ok: true as const, value: { changed: true, application: 'applied' } }
      }),
    }
    const result = await runAutoUninstallInstall(pm, SPEC, {
      releaseTag: 'v0.3.0-rc.1.20261214.1',
      version: '0.3.0-rc.1',
      tarballUrl: 'https://github.com/eiritsu/DeepSeek-Harness-plugins/releases/download/v0.3.0-rc.1.20261214.1/deepseek-ai-dsh-tools-connections-0.3.0-rc.1.tgz',
    })
    expect(result).toMatchObject({ phase: 'failed', rolledBack: true, error: 'network timeout' })
    expect(installCalls).toEqual([
      'https://github.com/eiritsu/DeepSeek-Harness-plugins/releases/download/v0.3.0-rc.1.20261214.1/deepseek-ai-dsh-tools-connections-0.3.0-rc.1.tgz',
      'file:/tmp/prev.tgz',
    ])
  })

  it('registers detail slots and disposes them with the plugin fiber', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify([{
      draft: false,
      tag_name: 'v0.3.0-rc.1.20261214.1',
      html_url: 'https://github.com/eiritsu/DeepSeek-Harness-plugins/releases/tag/v0.3.0-rc.1.20261214.1',
      assets: [{
        name: 'deepseek-ai-dsh-tools-connections-0.3.0-rc.1.tgz',
        browser_download_url: 'https://github.com/eiritsu/DeepSeek-Harness-plugins/releases/download/v0.3.0-rc.1.20261214.1/deepseek-ai-dsh-tools-connections-0.3.0-rc.1.tgz',
      }],
    }]), { status: 200 })))
    const ctx = new Context()
    await ctx.plugin(SlotRegistry).await()
    const slots = ctx.get('slots') as SlotRegistry
    slots.register({
      name: 'root',
      children: {
        'plugins.detail.badge': { kind: 'list', scope: 'root' },
        'plugins.detail.actions': { kind: 'list', scope: 'root' },
        'plugins.detail.section': { kind: 'list', scope: 'root' },
      },
    } as never, () => null)
    const locale = new LocaleRuntime(ctx)
    locale.setLocale('en')
    ctx.provide('locale', locale)

    let capturedController: ReturnType<typeof registerCommunitySelfUpdate> | undefined
    const fiber = ctx.plugin({
      inject: ['slots', 'locale'],
      apply: (scope: Context) => {
        capturedController = registerCommunitySelfUpdate(scope, SPEC)
      },
    })
    await fiber.await()

    expect(slots.entries('plugins.detail.badge')).toHaveLength(1)
    expect(slots.entries('plugins.detail.actions')).toHaveLength(1)
    expect(slots.entries('plugins.detail.section')).toHaveLength(1)

    // Must not throw Cordis `cannot get property "root" without inject` inside an injected child fiber.
    await capturedController?.check(true)
    expect(capturedController?.getSnapshot().checking).toBe(false)
    expect(capturedController?.getSnapshot().checkError).toBeUndefined()

    await fiber.dispose()
    expect(slots.entries('plugins.detail.badge')).toHaveLength(0)
    expect(slots.entries('plugins.detail.actions')).toHaveLength(0)
    expect(slots.entries('plugins.detail.section')).toHaveLength(0)
    await ctx.fiber.dispose()
  })

  it('recovers from stalled listBundles and settles checking state on timeout or CDN fallback', async () => {
    vi.useFakeTimers()
    const ctx = new Context()
    const hangingListBundles = vi.fn(() => new Promise<never>(() => {}))
    ctx.provide('remote.pluginManager', { listBundles: hangingListBundles } as never)

    const releaseReadme = [
      'https://github.com/eiritsu/DeepSeek-Harness-plugins/releases/download/',
      'v0.3.0-rc.1.20261214.1/deepseek-ai-dsh-tools-connections-0.3.0-rc.1.tgz',
    ].join('')
    const stalledApiAndRawThenCdn = vi.fn<typeof fetch>(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url.includes('cdn.jsdelivr.net')) return new Response(releaseReadme, { status: 200 })
      return new Promise<Response>(() => {})
    })

    const controller = createCommunityUpdateController(ctx, SPEC, stalledApiAndRawThenCdn)
    const pending = controller.check(true)
    expect(controller.getSnapshot().checking).toBe(true)

    await vi.advanceTimersByTimeAsync(15_000)
    await pending

    expect(hangingListBundles).toHaveBeenCalledWith()
    expect(controller.getSnapshot().checking).toBe(false)
    expect(controller.getSnapshot().release?.version).toBe('0.3.0-rc.1')
    expect(controller.getSnapshot().checkError).toBeUndefined()

    const alwaysStallingFetch = vi.fn<typeof fetch>(() => new Promise<Response>(() => {}))
    const failingController = createCommunityUpdateController(ctx, {
      ...SPEC,
      packageName: '@deepseek-ai/dsh-memory',
      assetPrefix: 'deepseek-ai-dsh-memory-',
      localeNamespace: 'communityUpdate.memory',
    }, alwaysStallingFetch)
    const pendingFailure = failingController.check(true)
    await vi.advanceTimersByTimeAsync(20_000)
    await pendingFailure

    expect(failingController.getSnapshot().checking).toBe(false)
    expect(failingController.getSnapshot().checkError).toBeTruthy()
    controller.dispose()
    failingController.dispose()
    await ctx.fiber.dispose()
  })
})
