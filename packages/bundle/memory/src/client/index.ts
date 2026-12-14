/**
 * Browser entry for DSH-Memory: the Memory page inside Settings.
 *
 * The page reads and writes memory through the Host's `/dsh-memory` routes,
 * because the store lives in the Host process and the page owns no service of
 * its own.
 * @module @deepseek-ai/dsh-memory/client
 */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import { MemorySection } from './page.tsx'
import { en, zh } from './locales.ts'
import { registerCommunitySelfUpdate } from '@deepseek-ai/dsh-util-community-update'

/** Locale namespace owned by this page. */
export const NS = 'settings.memory'

/** Services this page uses: the slot ledger and the locale dictionaries. */
export const inject = ['slots', 'locale']

/**
 * Register the dictionaries, then the Settings section once its seat exists.
 * @param ctx - Browser plugin context.
 * @returns the exact Cordis disposer.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'dsh-memory: dictionaries')
  ctx.effect(() => ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: 'memory',
    order: 95,
    label: () => ctx.locale.bind(NS)('nav'),
    locale: NS,
  }, MemorySection)), 'dsh-memory: settings section')
  registerCommunitySelfUpdate(ctx, {
    packageName: '@deepseek-ai/dsh-memory',
    currentVersion: '0.3.0-rc.1',
    assetPrefix: 'deepseek-ai-dsh-memory-',
    localeNamespace: 'communityUpdate.memory',
  })
}
