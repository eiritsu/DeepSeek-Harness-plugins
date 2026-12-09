/**
 * The Memory page inside Settings: counters, a search box, and the stored
 * records with a forget action.
 *
 * The page owns its own loading, search, and delete state; failures stay in the
 * page so a Host that is not serving memory leaves the rest of Settings usable.
 * @module @deepseek-ai/dsh-memory/client/page
 */

import { useCallback, useEffect, useId, useMemo, useState } from 'react'
import { Button, Input, Tag } from '@deepseek-ai/dsh-client-ui-primitives'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import css from './page.module.css'
import type { LocaleKey } from './locales.ts'

/** One record as the Host serves it. */
interface PageRecord {
  readonly id: string
  readonly layer: string
  readonly text: string
  readonly createdAt: number
  readonly updatedAt: number
  readonly importance: number
  readonly confidence: number
  readonly scope: string
  readonly workspace?: string
  readonly source: string
  readonly tags: readonly string[]
  readonly validUntil?: number
  readonly supersededBy?: string
  readonly contradicts?: string
}

/** One advertised model under a DSH LLM provider. */
interface ProviderModel {
  readonly id: string
  readonly name: string
}

/** One registered DSH LLM provider. */
interface ProviderEntry {
  readonly id: string
  readonly name: string
  readonly models: readonly ProviderModel[]
}

/** The Host's page payload. */
interface PageState {
  readonly stats: {
    readonly records: number
    readonly episodes: number
    readonly byLayer: Readonly<Record<string, number>>
    readonly pendingEpisodes: number
    readonly updatedAt?: number
  }
  readonly records: readonly PageRecord[]
  readonly extractionAvailable: boolean
  readonly extractionDisabledReason?: 'disabled' | 'no-dispatcher' | 'no-route'
  readonly extractionRoute?: { readonly provider: string; readonly model: string }
  readonly defaultRoute?: { readonly provider: string; readonly model: string }
  readonly availableProviders?: readonly ProviderEntry[]
}

/** What one on-demand extraction dispatch did, as the Host reports it. */
interface ExtractionOutcome {
  readonly pending: number
  readonly processed: number
  readonly written: number
  readonly skipped?: 'stopped' | 'disabled' | 'no-pending' | 'no-dispatcher' | 'no-route' | 'failed'
  readonly detail?: string
}

/** Route prefix the Host plugin serves. */
const ROUTE = '/dsh-memory'

/** Encode a provider/model pair into a single select option value. */
function encodeRoute(provider: string, model: string): string {
  return JSON.stringify([provider, model])
}

/** Decode a previously encoded provider/model option value. */
function decodeRoute(value: string): { readonly provider: string; readonly model: string } | undefined {
  if (value === '') return undefined
  const parsed = JSON.parse(value) as [string, string]
  return { provider: parsed[0], model: parsed[1] }
}

/** Render a caught failure as text, falling back to an optional localized default. */
function errorMessage(failure: unknown, fallback?: string): string {
  if (failure instanceof Error) return failure.message
  return fallback ?? String(failure)
}

/** Read one JSON response, rejecting a non-2xx status with the Host's message. */
async function readJson<T>(response: Response, t: MemorySectionProps['t']): Promise<T> {
  let body: unknown
  if (typeof response.text === 'function') {
    const raw = await response.text()
    try {
      body = JSON.parse(raw)
    } catch (_invalidJson: unknown) {
      if (typeof window !== 'undefined' && window.location.protocol === 'file:') {
        throw new Error(t('desktopHttpUnavailable'))
      }
      if (!response.ok) throw new Error(t('httpStatus', { status: response.status }))
      throw new Error(t('invalidJsonResponse'))
    }
  } else {
    body = await response.json()
  }
  if (!response.ok) {
    const message = typeof body === 'object' && body !== null && typeof (body as { error?: unknown }).error === 'string'
      ? (body as { error: string }).error
      : t('httpStatus', { status: response.status })
    throw new Error(message)
  }
  return body as T
}

/**
 * Post one JSON body to the Host.
 * @param path - route below the memory prefix.
 * @param body - JSON body to send.
 * @param t - namespace translate used for a status fallback.
 * @returns the decoded response body.
 */
async function post<T>(path: string, body: Record<string, unknown>, t: MemorySectionProps['t']): Promise<T> {
  return readJson<T>(await fetch(`${ROUTE}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }), t)
}

/** Props of the Memory page. */
export type MemorySectionProps = PropsRuntime<'settings.section'> & PropsLocale<'settings.memory'>

/** Localized layer label. */
function layerLabel(layer: string, t: MemorySectionProps['t']): string {
  const key: LocaleKey = layer === 'fact' ? 'layerFact' : layer === 'note' ? 'layerNote' : layer === 'schema' ? 'layerSchema' : 'layerSummary'
  return t(key)
}

/**
 * Render the Memory page.
 * @param props - slot runtime props plus the page dictionaries.
 * @returns the page content.
 */
export function MemorySection(props: MemorySectionProps) {
  const { t } = props
  const selectId = useId()
  const [state, setState] = useState<PageState | undefined>(undefined)
  const [error, setError] = useState<string | undefined>(undefined)
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<readonly PageRecord[] | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | undefined>(undefined)
  const [outcome, setOutcome] = useState<ExtractionOutcome | undefined>(undefined)
  const [confirming, setConfirming] = useState(false)

  const load = useCallback(async (): Promise<void> => {
    try {
      setState(await readJson<PageState>(await fetch(`${ROUTE}/state`, { cache: 'no-store' }), t))
      setError(undefined)
    } catch (failure: unknown) {
      setError(errorMessage(failure))
    }
  }, [t])

  useEffect(() => {
    void load()
  }, [load])

  const search = useCallback(async (text: string): Promise<void> => {
    if (text.trim() === '') {
      setResults(undefined)
      return
    }
    try {
      const reply = await post<{ hits: readonly { record: PageRecord }[] }>('/search', { text, limit: 50 }, t)
      setResults(reply.hits.map(hit => hit.record))
    } catch (failure: unknown) {
      setError(errorMessage(failure))
    }
  }, [t])

  const forget = useCallback(async (id: string): Promise<void> => {
    setBusy(true)
    try {
      await post<{ deleted: boolean }>('/delete', { id }, t)
      setNotice(t('deleted'))
      setResults(current => current?.filter(record => record.id !== id))
      await load()
    } catch (failure: unknown) {
      setError(errorMessage(failure, t('deleteFailed')))
    } finally {
      setBusy(false)
    }
  }, [load, t])

  const clearAll = useCallback(async (): Promise<void> => {
    setBusy(true)
    try {
      const reply = await post<{ removed: number }>('/clear', {}, t)
      setNotice(t('cleared', { count: reply.removed }))
      setConfirming(false)
      setResults(undefined)
      await load()
    } catch (failure: unknown) {
      setError(errorMessage(failure))
    } finally {
      setBusy(false)
    }
  }, [load, t])

  const distill = useCallback(async (): Promise<void> => {
    setBusy(true)
    try {
      const reply = await post<PageState & { extraction: ExtractionOutcome }>('/extract', {}, t)
      setState(reply)
      setOutcome(reply.extraction)
      setNotice(undefined)
      setError(undefined)
    } catch (failure: unknown) {
      setError(errorMessage(failure))
    } finally {
      setBusy(false)
    }
  }, [t])

  const selectRoute = useCallback(async (encoded: string): Promise<void> => {
    const picked = decodeRoute(encoded)
    setBusy(true)
    try {
      const reply = await post<PageState>('/route', picked ?? {}, t)
      setState(reply)
      setNotice(picked === undefined
        ? t('extractionModelReset')
        : t('extractionModelSaved', { provider: picked.provider, model: picked.model }))
      setError(undefined)
    } catch (failure: unknown) {
      setError(errorMessage(failure))
    } finally {
      setBusy(false)
    }
  }, [t])

  const pending = state?.stats.pendingEpisodes ?? 0
  const extractNotice = outcome === undefined ? undefined : outcomeNotice(outcome, t)
  const shown = results ?? state?.records ?? EMPTY_RECORDS
  const route = state?.extractionRoute
  const defaultRoute = state?.defaultRoute
  const providers = state?.availableProviders
  const selectedRouteValue = route === undefined ? '' : encodeRoute(route.provider, route.model)
  const selectedRouteInCatalog = route !== undefined
    && (providers?.some(provider => provider.id === route.provider && provider.models.some(model => model.id === route.model)) ?? false)
  const extractionLine = useMemo(() => {
    if (state === undefined) return ''
    if (!state.extractionAvailable) {
      if (state.extractionDisabledReason === 'disabled') return t('extractionOffDisabled')
      if (state.extractionDisabledReason === 'no-route') return t('extractionOffNoRoute')
      return t('extractionOff')
    }
    if (route === undefined) {
      if (defaultRoute !== undefined) {
        return t('extractionDefaultRoute', { provider: defaultRoute.provider, model: defaultRoute.model })
      }
      return t('extractionInherits')
    }
    return t('extractionOn', { provider: route.provider, model: route.model })
  }, [defaultRoute, route, state, t])

  return (
    <div className={css.page}>
      <header className={css.head}>
        <h2 className={css.title}>{t('title')}</h2>
        <p className={css.subtitle}>{t('subtitle')}</p>
        <div className={css.actions}>
          <Button variant="outline" size="sm" onClick={() => { void load() }} disabled={busy}>{t('refresh')}</Button>
          {state?.extractionAvailable === true && (
            <Button variant="outline" size="sm" onClick={() => { void distill() }} disabled={busy || pending === 0}>
              {busy ? t('extracting') : t('extractNow')}
            </Button>
          )}
          {confirming
            ? (
              <>
                <Button variant="primary" size="sm" onClick={() => { void clearAll() }} disabled={busy}>{t('clearAll')}</Button>
                <Button variant="ghost" size="sm" onClick={() => { setConfirming(false) }}>{t('cancel')}</Button>
              </>
            )
            : (
              <Button variant="ghost" size="sm" onClick={() => { setConfirming(true) }} disabled={(state?.stats.records ?? 0) === 0}>
                {t('deleteAll')}
              </Button>
            )}
        </div>
        {confirming && <p className={css.warn} role="alert">{t('deleteAllConfirm')}</p>}
        {notice !== undefined && <p className={css.notice} role="status">{notice}</p>}
        {extractNotice !== undefined && <p className={css.notice} role="status">{extractNotice}</p>}
        {error !== undefined && <p className={css.error} role="alert">{t('loadFailed')} {error}</p>}
      </header>

      <section className={css.counters}>
        <Counter label={t('statsRecords')} value={state?.stats.records ?? 0} />
        <Counter label={t('statsEpisodes')} value={state?.stats.episodes ?? 0} />
        <Counter label={t('statsPending')} value={state?.stats.pendingEpisodes ?? 0} />
      </section>
      {extractionLine !== '' && <p className={css.hint}>{extractionLine}</p>}
      {state !== undefined && (providers !== undefined || route !== undefined) && (
        <div className={css.routeRow}>
          <label htmlFor={selectId} className={css.routeLabel}>{t('extractionModelLabel')}</label>
          <select
            id={selectId}
            className={css.select}
            value={selectedRouteValue}
            disabled={busy}
            onChange={(event) => { void selectRoute(event.currentTarget.value) }}
          >
            <option value="">{t('extractionModelAuto')}</option>
            {route !== undefined && !selectedRouteInCatalog && (
              <option value={selectedRouteValue}>{`${route.provider} / ${route.model}`}</option>
            )}
            {providers?.map(provider => (
              <optgroup key={provider.id} label={provider.name}>
                {provider.models.map(model => (
                  <option key={model.id} value={encodeRoute(provider.id, model.id)}>
                    {model.name}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </div>
      )}
      {providers !== undefined && (
        <div className={css.providerRow}>
          <span className={css.hint}>{t('availableProvidersLabel')}</span>
          {providers.length === 0
            ? <span className={css.hint}>{t('availableProvidersEmpty')}</span>
            : providers.map(provider => (
              <Tag key={provider.id} tone="neutral">
                {t('providerModelSummary', { name: provider.name, count: provider.models.length })}
              </Tag>
            ))}
        </div>
      )}
      {state?.extractionAvailable === true && pending === 0 && <p className={css.hint}>{t('extractPendingNone')}</p>}

      <section className={css.searchRow}>
        <Input
          value={query}
          placeholder={t('searchPlaceholder')}
          aria-label={t('search')}
          onChange={(event) => { setQuery(event.currentTarget.value) }}
          onKeyDown={(event) => { if (event.key === 'Enter') void search(query) }}
        />
        <Button variant="outline" size="sm" onClick={() => { void search(query) }}>{t('search')}</Button>
      </section>

      <h3 className={css.sectionTitle}>{results === undefined ? t('records') : t('search')}</h3>
      {shown.length === 0
        ? <p className={css.hint}>{results === undefined ? t('recordsEmpty') : t('searchEmpty')}</p>
        : (
          <ul className={css.list}>
            {shown.map(record => (
              <li key={record.id} className={css.row}>
                <div className={css.rowHead}>
                  <Tag tone="info">{layerLabel(record.layer, t)}</Tag>
                  <Tag tone={record.scope === 'global' ? 'success' : 'neutral'}>
                    {record.scope === 'global' ? t('scopeGlobal') : t('scopeWorkspace')}
                  </Tag>
                  {record.validUntil !== undefined && <Tag tone="warning">{t('statusSuperseded')}</Tag>}
                  {record.tags.map(tag => (
                    <Tag key={tag} tone="neutral">{tag}</Tag>
                  ))}
                  <span className={css.meta}>
                    {t('importance')} {record.importance.toFixed(2)} · {t('confidenceLabel')} {record.confidence.toFixed(2)} · {t('sourceLabel')} {record.source}
                    {record.workspace !== undefined ? ` · ${t('workspaceLabel')} ${record.workspace}` : ''}
                    {` · ${t('updated')} ${new Date(record.updatedAt).toLocaleString()}`}
                  </span>
                </div>
                <p className={css.text}>{record.text}</p>
                <div className={css.rowActions}>
                  <Button variant="ghost" size="sm" onClick={() => { void forget(record.id) }} disabled={busy}>{t('delete')}</Button>
                </div>
              </li>
            ))}
          </ul>
        )}
    </div>
  )
}

/**
 * Render the outcome of one on-demand extraction dispatch.
 * @param outcome - what the Host reported.
 * @param t - namespace translate.
 * @returns the line to show, or undefined when the dispatch succeeded silently.
 */
function outcomeNotice(outcome: ExtractionOutcome, t: MemorySectionProps['t']): string | undefined {
  switch (outcome.skipped) {
    case 'no-pending':
      return t('extractPendingNone')
    case 'no-route':
      return t('extractSkippedNoRoute')
    case 'no-dispatcher':
      return t('extractSkippedNoDispatcher')
    case 'disabled':
      return t('extractSkippedDisabled')
    case 'stopped':
      return t('extractSkippedStopped')
    case 'failed':
      return t('extractSkippedFailed', { detail: outcome.detail ?? '' })
    case undefined:
      return t('extractDone', { processed: outcome.processed, written: outcome.written })
    /* v8 ignore next -- ExtractionOutcome.skipped is a closed union */
    default:
      return undefined
  }
}

/** Stable empty list so an unloaded page renders without a new array each time. */
const EMPTY_RECORDS: readonly PageRecord[] = []

/**
 * Render one counter tile.
 * @param props.label - localized counter label.
 * @param props.value - current count.
 * @returns the tile.
 */
function Counter(props: { label: string; value: number }) {
  return (
    <div className={css.counter}>
      <span className={css.counterValue}>{props.value}</span>
      <span className={css.counterLabel}>{props.label}</span>
    </div>
  )
}
