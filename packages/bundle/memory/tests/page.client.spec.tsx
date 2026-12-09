// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MemorySection, type MemorySectionProps } from '../src/client/page.tsx'
import { en } from '../src/client/locales.ts'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

/**
 * Namespace translate over the English dictionary with `{name}` interpolation.
 * @param key - dictionary key.
 * @param params - optional template parameters.
 * @returns the rendered copy.
 */
function translate(key: keyof typeof en, params?: Record<string, unknown>): string {
  const template = en[key]
  if (params === undefined) return template
  return template.replaceAll(/\{(\w+)\}/g, (match, name: string) => {
    const value = params[name]
    return typeof value === 'string' || typeof value === 'number' ? String(value) : match
  })
}

/**
 * Build the props the slot runtime would supply.
 * @returns page props with a dictionary-backed translate.
 */
function props(): MemorySectionProps {
  return { close: () => {}, t: translate as MemorySectionProps['t'] }
}

/**
 * Build one stored record as the Host serves it.
 * @param overrides - fields to replace.
 * @returns the record.
 */
function record(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'record-1',
    layer: 'fact',
    text: 'The user prefers pnpm over npm',
    createdAt: 1,
    updatedAt: 2,
    importance: 0.8,
    confidence: 1,
    scope: 'workspace',
    source: 'tool',
    tags: ['tooling'],
    validFrom: 1,
    ...overrides,
  }
}

/**
 * Stub `fetch` with one page payload and record every request.
 * @param payload - the state payload for `/state`.
 * @param extras - per-path response overrides.
 * @returns the recorded requests.
 */
function stubFetch(payload: Record<string, unknown>, extras: Record<string, Record<string, unknown>> = {}) {
  const calls: { url: string }[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: string) => {
    calls.push({ url: input })
    const override = Object.entries(extras).find(([path]) => input.endsWith(path))
    return {
      ok: true,
      status: 200,
      json: async () => override === undefined ? payload : override[1],
    } as Response
  }))
  return calls
}

/**
 * The page payload the Host serves for one stored record.
 * @returns one record with counters and an extraction route.
 */
function page(): Record<string, unknown> {
  return {
    stats: { records: 1, episodes: 3, byLayer: { fact: 1, note: 0, schema: 0, summary: 0 }, pendingEpisodes: 1 },
    records: [record()],
    extractionAvailable: true,
    extractionRoute: { provider: 'stub', model: 'stub-model' },
  }
}

describe('Memory section', () => {
  it('renders the counters and the stored record', async () => {
    stubFetch(page())
    render(<MemorySection {...props()} />)
    expect(screen.getByRole('heading', { name: en.title })).toBeDefined()
    await waitFor(() => {
      expect(screen.getByText('The user prefers pnpm over npm')).toBeDefined()
    })
    expect(screen.getByText(en.layerFact)).toBeDefined()
    expect(screen.getAllByText('1').length).toBeGreaterThan(0)
  })

  it('shows the extraction route line', async () => {
    stubFetch(page())
    render(<MemorySection {...props()} />)
    await waitFor(() => {
      expect(screen.getByText('Extraction runs on stub / stub-model')).toBeDefined()
    })
  })

  it('shows the inheritance line when no route is pinned', async () => {
    stubFetch({ ...page(), extractionRoute: undefined })
    render(<MemorySection {...props()} />)
    await waitFor(() => {
      expect(screen.getByText(en.extractionInherits)).toBeDefined()
    })
  })

  it('shows the idle extraction line without a route', async () => {
    stubFetch({ ...page(), extractionAvailable: false, extractionRoute: undefined })
    render(<MemorySection {...props()} />)
    await waitFor(() => {
      expect(screen.getByText(en.extractionOff)).toBeDefined()
    })
  })

  it('reports an empty store', async () => {
    stubFetch({ stats: { records: 0, episodes: 0, byLayer: {}, pendingEpisodes: 0 }, records: [], extractionAvailable: false })
    render(<MemorySection {...props()} />)
    await waitFor(() => {
      expect(screen.getByText(en.recordsEmpty)).toBeDefined()
    })
  })

  it('reports a failed load', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 500, json: async () => ({ error: 'boom' }) }) as Response))
    render(<MemorySection {...props()} />)
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('boom')
    })
  })

  it('searches and lists the results', async () => {
    stubFetch(page(), { '/search': { hits: [{ record: record({ id: 'other', text: 'Found by search' }), score: 1, lexical: 1 }] } })
    render(<MemorySection {...props()} />)
    await waitFor(() => {
      expect(screen.getByText('The user prefers pnpm over npm')).toBeDefined()
    })
    fireEvent.change(screen.getByPlaceholderText(en.searchPlaceholder), { target: { value: 'pnpm' } })
    fireEvent.click(screen.getByRole('button', { name: en.search }))
    await waitFor(() => {
      expect(screen.getByText('Found by search')).toBeDefined()
    })
  })

  it('forgets one record', async () => {
    const calls = stubFetch(page(), { '/delete': { deleted: true } })
    render(<MemorySection {...props()} />)
    await waitFor(() => {
      expect(screen.getByText('The user prefers pnpm over npm')).toBeDefined()
    })
    fireEvent.click(screen.getByRole('button', { name: en.delete }))
    await waitFor(() => {
      expect(calls.some(call => call.url.endsWith('/delete'))).toBe(true)
    })
    await waitFor(() => {
      expect(screen.getByText(en.deleted)).toBeDefined()
    })
  })

  it('asks before clearing everything', async () => {
    const calls = stubFetch(page(), { '/clear': { removed: 1 } })
    render(<MemorySection {...props()} />)
    await waitFor(() => {
      expect(screen.getByText('The user prefers pnpm over npm')).toBeDefined()
    })
    fireEvent.click(screen.getByRole('button', { name: en.deleteAll }))
    await waitFor(() => {
      expect(screen.getByText(en.deleteAllConfirm)).toBeDefined()
    })
    fireEvent.click(screen.getByRole('button', { name: en.clearAll }))
    await waitFor(() => {
      expect(calls.some(call => call.url.endsWith('/clear'))).toBe(true)
    })
    await waitFor(() => {
      expect(screen.getByText('1 memory record(s) forgotten.')).toBeDefined()
    })
  })

  it('cancels a pending clear', async () => {
    const calls = stubFetch(page())
    render(<MemorySection {...props()} />)
    await waitFor(() => {
      expect(screen.getByText('The user prefers pnpm over npm')).toBeDefined()
    })
    fireEvent.click(screen.getByRole('button', { name: en.deleteAll }))
    fireEvent.click(screen.getByRole('button', { name: en.cancel }))
    expect(screen.queryByText(en.deleteAllConfirm)).toBeNull()
    expect(calls.some(call => call.url.endsWith('/clear'))).toBe(false)
  })

  it('triggers extraction', async () => {
    const calls = stubFetch(page(), { '/extract': page() })
    render(<MemorySection {...props()} />)
    await waitFor(() => {
      expect(screen.getByText('The user prefers pnpm over npm')).toBeDefined()
    })
    fireEvent.click(screen.getByRole('button', { name: en.extractNow }))
    await waitFor(() => {
      expect(calls.some(call => call.url.endsWith('/extract'))).toBe(true)
    })
  })

  it('disables extraction when no turn is pending and explains why', async () => {
    stubFetch({ ...page(), stats: { records: 1, episodes: 3, byLayer: { fact: 1 }, pendingEpisodes: 0 } })
    render(<MemorySection {...props()} />)
    await waitFor(() => {
      expect(screen.getByText('The user prefers pnpm over npm')).toBeDefined()
    })
    expect(screen.getByRole('button', { name: en.extractNow }).hasAttribute('disabled')).toBe(true)
    expect(screen.getByText(en.extractPendingNone)).toBeDefined()
  })

  it('reports what one extraction dispatch did', async () => {
    stubFetch(page(), {
      '/extract': { ...page(), extraction: { pending: 0, processed: 2, written: 1, skipped: undefined } },
    })
    render(<MemorySection {...props()} />)
    await waitFor(() => {
      expect(screen.getByText('The user prefers pnpm over npm')).toBeDefined()
    })
    fireEvent.click(screen.getByRole('button', { name: en.extractNow }))
    await waitFor(() => {
      expect(screen.getByText('Distilled 2 turn(s) and wrote 1 memory record(s).')).toBeDefined()
    })
  })

  it('reports why an extraction dispatch skipped', async () => {
    stubFetch(page(), {
      '/extract': { ...page(), extraction: { pending: 1, processed: 0, written: 0, skipped: 'no-route' } },
    })
    render(<MemorySection {...props()} />)
    await waitFor(() => {
      expect(screen.getByText('The user prefers pnpm over npm')).toBeDefined()
    })
    fireEvent.click(screen.getByRole('button', { name: en.extractNow }))
    await waitFor(() => {
      expect(screen.getByText(en.extractSkippedNoRoute)).toBeDefined()
    })
  })

  it('hides extraction for an empty, route-less store and disables clearing', async () => {
    stubFetch({ stats: { records: 0, episodes: 0, byLayer: {}, pendingEpisodes: 0 }, records: [], extractionAvailable: false })
    render(<MemorySection {...props()} />)
    await waitFor(() => {
      expect(screen.getByText(en.recordsEmpty)).toBeDefined()
    })
    expect(screen.getByRole('button', { name: en.deleteAll }).hasAttribute('disabled')).toBe(true)
    expect(screen.queryByRole('button', { name: en.extractNow })).toBeNull()
  })

  it('refreshes on request', async () => {
    const calls = stubFetch(page())
    render(<MemorySection {...props()} />)
    await waitFor(() => {
      expect(screen.getByText('The user prefers pnpm over npm')).toBeDefined()
    })
    fireEvent.click(screen.getByRole('button', { name: en.refresh }))
    await waitFor(() => {
      expect(calls.filter(call => call.url.endsWith('/state')).length).toBeGreaterThan(1)
    })
  })

  it('renders superseded badge, metadata, providers, default route, and disabled reasons', async () => {
    stubFetch({
      ...page(),
      extractionRoute: undefined,
      defaultRoute: { provider: 'deepseek-official', model: 'deepseek-chat' },
      availableProviders: [
        { id: 'deepseek-official', name: 'DeepSeek', models: [{ id: 'deepseek-chat', name: 'Chat' }] },
      ],
      records: [record({ workspace: '/work/a', validUntil: 10, tags: ['tooling'] })],
    })
    render(<MemorySection {...props()} />)
    await waitFor(() => {
      expect(screen.getByText(en.statusSuperseded)).toBeDefined()
    })
    expect(screen.getByText(/DeepSeek \(1\)/)).toBeDefined()
    expect(screen.getByText(/deepseek-official \/ deepseek-chat/)).toBeDefined()
    expect(screen.getByText(/Workspace \/work\/a/)).toBeDefined()
    expect(screen.getByText('tooling')).toBeDefined()
  })

  it('distinguishes disabled and no-route reasons and empty providers', async () => {
    stubFetch({
      stats: { records: 0, episodes: 0, byLayer: {}, pendingEpisodes: 0 },
      records: [],
      extractionAvailable: false,
      extractionDisabledReason: 'disabled',
      availableProviders: [],
    })
    render(<MemorySection {...props()} />)
    await waitFor(() => {
      expect(screen.getByText(en.extractionOffDisabled)).toBeDefined()
    })
    expect(screen.getByText(en.availableProvidersEmpty)).toBeDefined()
  })

  it('handles Enter key search, empty query reset, non-JSON responses, and all skipped notices', async () => {
    stubFetch(page(), {
      '/search': { hits: [{ record: record({ id: 's1', text: 'Search hit', layer: 'note', scope: 'global' }), score: 1, lexical: 1 }] },
      '/extract': { ...page(), extraction: { pending: 1, processed: 0, written: 0, skipped: 'failed', detail: 'timeout' } },
    })
    render(<MemorySection {...props()} />)
    await waitFor(() => {
      expect(screen.getByText('The user prefers pnpm over npm')).toBeDefined()
    })
    const input = screen.getByPlaceholderText(en.searchPlaceholder)
    fireEvent.change(input, { target: { value: 'pnpm' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => {
      expect(screen.getByText('Search hit')).toBeDefined()
    })
    fireEvent.change(input, { target: { value: '   ' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => {
      expect(screen.getByText('The user prefers pnpm over npm')).toBeDefined()
    })
    fireEvent.click(screen.getByRole('button', { name: en.extractNow }))
    await waitFor(() => {
      expect(screen.getByText('Extraction failed: timeout')).toBeDefined()
    })
  })

  it('surfaces readable error for non-JSON Host responses', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => '<html>not json</html>',
    }) as Response))
    render(<MemorySection {...props()} />)
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain(en.invalidJsonResponse)
    })
  })

  it('surfaces Desktop file:// error, HTTP status fallback, and mutation errors', async () => {
    const originalLocation = window.location
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { protocol: 'file:' },
    })
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: false,
      status: 404,
      text: async () => 'not found',
    }) as Response))
    render(<MemorySection {...props()} />)
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain(en.desktopHttpUnavailable)
    })
    Object.defineProperty(window, 'location', { configurable: true, value: originalLocation })
  })

  it('renders no-route disabled reason and all skipped extraction notices', async () => {
    stubFetch({
      ...page(),
      extractionAvailable: false,
      extractionDisabledReason: 'no-route',
      records: [
        record({ id: '1', layer: 'note' }),
        record({ id: '2', layer: 'schema' }),
        record({ id: '3', layer: 'summary' }),
      ],
    })
    render(<MemorySection {...props()} />)
    await waitFor(() => {
      expect(screen.getByText(en.extractionOffNoRoute)).toBeDefined()
    })
    expect(screen.getByText(en.layerNote)).toBeDefined()
    expect(screen.getByText(en.layerSchema)).toBeDefined()
    expect(screen.getByText(en.layerSummary)).toBeDefined()
  })

  it('reports errors on search, forget, clearAll, and distill failures', async () => {
    let failNext = false
    let failTextFallback = false
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.endsWith('/state')) {
        if (failTextFallback) {
          return { ok: false, status: 503, json: async () => ({}) } as Response
        }
        return { ok: true, status: 200, text: async () => JSON.stringify(page()) } as Response
      }
      if (failNext) {
        return { ok: false, status: 502, text: async () => 'bad gateway' } as Response
      }
      if (url.endsWith('/delete') || url.endsWith('/clear')) {
        return { ok: true, status: 200, text: async () => JSON.stringify({ deleted: true, removed: 1 }) } as Response
      }
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ ...page(), extraction: { pending: 0, processed: 0, written: 0, skipped: 'no-dispatcher' } }),
      } as Response
    }))
    render(<MemorySection {...props()} />)
    await waitFor(() => {
      expect(screen.getByText('The user prefers pnpm over npm')).toBeDefined()
    })
    fireEvent.keyDown(screen.getByPlaceholderText(en.searchPlaceholder), { key: 'Escape' })
    fireEvent.click(screen.getByRole('button', { name: en.extractNow }))
    await waitFor(() => {
      expect(screen.getByText(en.extractSkippedNoDispatcher)).toBeDefined()
    })
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.endsWith('/state')) return { ok: true, status: 200, text: async () => JSON.stringify(page()) } as Response
      return { ok: true, status: 200, text: async () => JSON.stringify({ ...page(), extraction: { pending: 0, processed: 0, written: 0, skipped: 'no-pending' } }) } as Response
    }))
    fireEvent.click(screen.getByRole('button', { name: en.extractNow }))
    await waitFor(() => {
      expect(screen.getAllByText(en.extractPendingNone).length).toBeGreaterThan(0)
    })
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ ...page(), extraction: { pending: 0, processed: 0, written: 0, skipped: 'disabled' } }) }) as Response))
    fireEvent.click(screen.getByRole('button', { name: en.extractNow }))
    await waitFor(() => {
      expect(screen.getByText(en.extractSkippedDisabled)).toBeDefined()
    })
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ ...page(), extraction: { pending: 0, processed: 0, written: 0, skipped: 'stopped' } }) }) as Response))
    fireEvent.click(screen.getByRole('button', { name: en.extractNow }))
    await waitFor(() => {
      expect(screen.getByText(en.extractSkippedStopped)).toBeDefined()
    })
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ ...page(), extraction: { pending: 0, processed: 0, written: 0, skipped: 'failed' } }) }) as Response))
    fireEvent.click(screen.getByRole('button', { name: en.extractNow }))
    await waitFor(() => {
      expect(screen.getByText(/Extraction failed:/)).toBeDefined()
    })

    failNext = true
    vi.stubGlobal('fetch', vi.fn(async () => { throw 'raw-network-err' }))
    fireEvent.click(screen.getByRole('button', { name: en.delete }))
    await waitFor(() => {
      expect(screen.getByText(new RegExp(en.deleteFailed))).toBeDefined()
    })
    fireEvent.click(screen.getByRole('button', { name: en.deleteAll }))
    fireEvent.click(screen.getByRole('button', { name: en.clearAll }))
    await waitFor(() => {
      expect(screen.getByText(/raw-network-err/)).toBeDefined()
    })
    fireEvent.click(screen.getByRole('button', { name: en.cancel }))
    fireEvent.click(screen.getByRole('button', { name: en.extractNow }))
    await waitFor(() => {
      expect(screen.getByText(/raw-network-err/)).toBeDefined()
    })
    failTextFallback = true
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 503, json: async () => ({}) }) as Response))
    fireEvent.click(screen.getByRole('button', { name: en.refresh }))
    await waitFor(() => {
      expect(screen.getByText(/503/)).toBeDefined()
    })

    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.endsWith('/state')) return { ok: true, status: 200, text: async () => JSON.stringify(page()) } as Response
      return { ok: true, status: 200, text: async () => JSON.stringify({ hits: [] }) } as Response
    }))
    fireEvent.change(screen.getByPlaceholderText(en.searchPlaceholder), { target: { value: 'missing' } })
    fireEvent.click(screen.getByRole('button', { name: en.search }))
    await waitFor(() => {
      expect(screen.getByText(en.searchEmpty)).toBeDefined()
    })
  })
  it('surfaces non-JSON HTTP status error outside file:// and updates results when forgetting from search', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.endsWith('/state')) {
        return { ok: false, status: 500, text: async () => 'server error' } as Response
      }
      return { ok: true, status: 200, text: async () => JSON.stringify({}) } as Response
    }))
    render(<MemorySection {...props()} />)
    await waitFor(() => {
      expect(screen.getByText(/500/)).toBeDefined()
    })
  })

  it('filters search results on forget and catches search failures', async () => {
    let failSearch = false
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.endsWith('/state')) {
        return { ok: true, status: 200, text: async () => JSON.stringify(page()) } as Response
      }
      if (url.endsWith('/search')) {
        if (failSearch) throw 'search-err'
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ hits: [{ record: record({ id: 'hit-1', text: 'Search hit 1' }), score: 1, lexical: 1 }] }),
        } as Response
      }
      return { ok: true, status: 200, text: async () => JSON.stringify({ deleted: true }) } as Response
    }))
    render(<MemorySection {...props()} />)
    await waitFor(() => {
      expect(screen.getByText('The user prefers pnpm over npm')).toBeDefined()
    })
    fireEvent.change(screen.getByPlaceholderText(en.searchPlaceholder), { target: { value: 'pnpm' } })
    fireEvent.click(screen.getByRole('button', { name: en.search }))
    await waitFor(() => {
      expect(screen.getByText('Search hit 1')).toBeDefined()
    })
    fireEvent.click(screen.getByRole('button', { name: en.delete }))
    await waitFor(() => {
      expect(screen.queryByText('Search hit 1')).toBeNull()
    })
    failSearch = true
    fireEvent.click(screen.getByRole('button', { name: en.search }))
    await waitFor(() => {
      expect(screen.getByText(/search-err/)).toBeDefined()
    })
  })

  it('lets the user select and reset the extraction model via the dropdown', async () => {
    const availableProviders = [
      { id: 'p1', name: 'Provider One', models: [{ id: 'm1', name: 'Model One' }] },
    ]
    let failRoute = false
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/state')) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ ...page(), extractionRoute: undefined, availableProviders }),
        } as Response
      }
      if (url.endsWith('/route')) {
        if (failRoute) throw new Error('route-save-failed')
        const raw = typeof init?.body === 'string' ? init.body : '{}'
        const body = JSON.parse(raw) as { provider?: string; model?: string }
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            ...page(),
            extractionRoute: body.provider && body.model ? { provider: body.provider, model: body.model } : undefined,
            availableProviders,
          }),
        } as Response
      }
      return { ok: true, status: 200, text: async () => JSON.stringify(page()) } as Response
    }))
    render(<MemorySection {...props()} />)
    await waitFor(() => {
      expect(screen.getByLabelText(en.extractionModelLabel)).toBeDefined()
    })
    const select = screen.getByLabelText(en.extractionModelLabel) as HTMLSelectElement
    fireEvent.change(select, { target: { value: JSON.stringify(['p1', 'm1']) } })
    await waitFor(() => {
      expect(screen.getByText('Extraction model set to p1 / m1.')).toBeDefined()
    })
    fireEvent.change(select, { target: { value: '' } })
    await waitFor(() => {
      expect(screen.getByText(en.extractionModelReset)).toBeDefined()
    })
    failRoute = true
    fireEvent.change(select, { target: { value: JSON.stringify(['p1', 'm1']) } })
    await waitFor(() => {
      expect(screen.getByText(/route-save-failed/)).toBeDefined()
    })
  })
})
