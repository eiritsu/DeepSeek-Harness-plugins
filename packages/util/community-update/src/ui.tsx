/** Shared Plugins detail badge, header action, and update section UI. */
import { useEffect, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots'
import { Button, IconRefreshOutlineRegular, Tag } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import {
  createCommunityUpdateController,
  type CommunityUpdateController,
  type CommunityUpdateSpec,
} from './updater.ts'

/** Localized strings registered under each bundle's own update namespace. */
export const communityUpdateEn = {
  badgeUpdate: 'Update {version}',
  actionCheck: 'Check updates',
  actionChecking: 'Checking…',
  actionUpdate: 'Update to {version}',
  actionReinstall: 'Reinstall release',
  actionUpdating: 'Updating…',
  sectionTitle: 'Release updates',
  sectionSummary: 'Automatically uninstalls the old archive and installs the latest GitHub Release.',
  currentVersion: 'Installed',
  latestRelease: 'Latest Release',
  notChecked: 'Not checked yet',
  statusRemoving: 'Uninstalling current package…',
  statusInstalling: 'Installing {tag} ({version})… The plugin will reload automatically.',
  statusDone: 'Updated to {version} ({tag}).',
  statusRestart: 'Installed {version} ({tag}). Restart the app to finish applying changes.',
  statusFailed: 'Update failed: {message}',
  statusRolledBack: 'Update failed ({message}); restored the previous version.',
  dismiss: 'Dismiss',
  openRelease: 'View Release',
} as const

export const communityUpdateZh = {
  badgeUpdate: '可更新 {version}',
  actionCheck: '检查更新',
  actionChecking: '检查中…',
  actionUpdate: '更新到 {version}',
  actionReinstall: '重装此版本',
  actionUpdating: '更新中…',
  sectionTitle: '版本更新',
  sectionSummary: '自动执行卸载旧版本并重新安装 GitHub Release 压缩包，安装失败时自动回滚。',
  currentVersion: '当前版本',
  latestRelease: '最新 Release',
  notChecked: '尚未检查',
  statusRemoving: '正在卸载旧版本…',
  statusInstalling: '正在安装 {tag}（{version}）… 插件将自动重载生效。',
  statusDone: '已完成更新：{version}（{tag}）。',
  statusRestart: '已安装 {version}（{tag}），请重启应用生效。',
  statusFailed: '更新失败：{message}',
  statusRolledBack: '更新失败（{message}），已自动回滚到原版本。',
  dismiss: '知道了',
  openRelease: '查看 Release',
} as const

export type CommunityUpdateLocaleKey = keyof typeof communityUpdateEn

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Shared community bundle self-update UI dictionary. */
    'communityUpdate.shared': CommunityUpdateLocaleKey
  }
}

const SECTION_STYLE: CSSProperties = {
  border: '1px solid var(--dsw-alias-border-l2)',
  borderRadius: 'var(--dsw-radius-lg, 12px)',
  padding: '16px',
  display: 'flex',
  flexDirection: 'column',
  gap: '12px',
}

const ROW_STYLE: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '12px',
  flexWrap: 'wrap',
}

const META_STYLE: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: '8px',
  flexWrap: 'wrap',
  fontSize: '13px',
  color: 'var(--dsw-alias-label-secondary)',
}

const MUTED_STYLE: CSSProperties = {
  margin: 0,
  fontSize: '13px',
  lineHeight: 1.5,
  color: 'var(--dsw-alias-label-tertiary)',
}

const ERROR_STYLE: CSSProperties = {
  margin: 0,
  fontSize: '13px',
  lineHeight: 1.5,
  color: 'var(--dsw-alias-state-danger-primary, #d92d20)',
}

function useUpdateState(controller: CommunityUpdateController, active: boolean) {
  const snapshot = useSyncExternalStore(
    listener => controller.subscribe(listener),
    () => controller.getSnapshot(),
    () => controller.getSnapshot(),
  )
  useEffect(() => { if (active) controller.ensureChecked() }, [controller, active])
  return snapshot
}

function targetBundleMatches(
  props: PropsRuntime<'plugins.detail.badge' | 'plugins.detail.actions' | 'plugins.detail.section'>,
  packageName: string,
): boolean {
  return props.subject.kind === 'bundle' && props.subject.pkg.name === packageName
}

function createDetailComponents(controller: CommunityUpdateController, spec: CommunityUpdateSpec) {
  function UpdateBadge(props: PropsRuntime<'plugins.detail.badge'> & PropsLocale<'communityUpdate.shared'>): ReactNode {
    const active = targetBundleMatches(props, spec.packageName)
    const state = useUpdateState(controller, active)
    if (!active) return null
    if (!state.release?.updateAvailable) return null
    return <Tag tone="info">{props.t('badgeUpdate', { version: state.release.version })}</Tag>
  }

  function UpdateActions(props: PropsRuntime<'plugins.detail.actions'> & PropsLocale<'communityUpdate.shared'>): ReactNode {
    const active = targetBundleMatches(props, spec.packageName)
    const state = useUpdateState(controller, active)
    if (!active) return null
    const { release, checking, busy } = state
    if (busy) {
      return (
        <Button variant="outline" size="sm" icon={<IconRefreshOutlineRegular size={13} />} disabled>
          {props.t('actionUpdating')}
        </Button>
      )
    }
    if (release !== undefined && (release.updateAvailable || release.sourceDiffers)) {
      return (
        <Button
          variant="primary"
          size="sm"
          icon={<IconRefreshOutlineRegular size={13} />}
          onClick={() => { void controller.applyUpdate() }}
        >
          {props.t(release.updateAvailable ? 'actionUpdate' : 'actionReinstall', { version: release.version })}
        </Button>
      )
    }
    return (
      <Button
        variant="outline"
        size="sm"
        icon={<IconRefreshOutlineRegular size={13} />}
        disabled={checking}
        onClick={() => { void controller.check(true) }}
      >
        {props.t(checking ? 'actionChecking' : 'actionCheck')}
      </Button>
    )
  }

  function UpdateSection(props: PropsRuntime<'plugins.detail.section'> & PropsLocale<'communityUpdate.shared'>): ReactNode {
    const active = targetBundleMatches(props, spec.packageName)
    const state = useUpdateState(controller, active)
    if (!active) return null
    const { release, checking, busy, checkError, status } = state
    const installButtonLabel = busy
      ? props.t('actionUpdating')
      : release?.updateAvailable
        ? props.t('actionUpdate', { version: release.version })
        : props.t('actionReinstall')

    return (
      <section style={SECTION_STYLE} data-community-self-update={spec.packageName}>
        <div style={ROW_STYLE}>
          <div>
            <h4 style={{ margin: 0, fontSize: '14px', lineHeight: '20px' }}>{props.t('sectionTitle')}</h4>
            <p style={MUTED_STYLE}>{props.t('sectionSummary')}</p>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            <Button
              variant="outline"
              size="sm"
              disabled={checking || busy}
              onClick={() => { void controller.check(true) }}
            >
              {props.t(checking ? 'actionChecking' : 'actionCheck')}
            </Button>
            {release !== undefined ? (
              <Button
                variant={release.updateAvailable || release.sourceDiffers ? 'primary' : 'outline'}
                size="sm"
                icon={<IconRefreshOutlineRegular size={13} />}
                disabled={busy}
                onClick={() => { void controller.applyUpdate() }}
              >
                {installButtonLabel}
              </Button>
            ) : null}
          </div>
        </div>

        <div style={META_STYLE}>
          <span>{props.t('currentVersion')}: <code>{spec.currentVersion}</code></span>
          <span>·</span>
          <span>
            {props.t('latestRelease')}:{' '}
            {release === undefined
              ? props.t('notChecked')
              : <><code>{release.version}</code> (<code>{release.releaseTag}</code>)</>}
          </span>
          {release !== undefined ? (
            <>
              <span>·</span>
              <a href={release.releasePageUrl} target="_blank" rel="noreferrer">{props.t('openRelease')}</a>
            </>
          ) : null}
        </div>

        {checkError !== undefined ? <p style={ERROR_STYLE} role="alert">{checkError}</p> : null}

        {status.phase === 'removing' ? <p style={MUTED_STYLE} role="status">{props.t('statusRemoving')}</p> : null}
        {status.phase === 'installing' ? (
          <p style={MUTED_STYLE} role="status">
            {props.t('statusInstalling', {
              tag: status.releaseTag ?? '',
              version: status.toVersion ?? '',
            })}
          </p>
        ) : null}
        {status.phase === 'done' ? (
          <div style={ROW_STYLE} role="status">
            <Tag tone="success">
              {props.t('statusDone', { version: status.toVersion ?? spec.currentVersion, tag: status.releaseTag ?? '' })}
            </Tag>
            <Button variant="ghost" size="sm" onClick={() => { controller.dismissStatus() }}>{props.t('dismiss')}</Button>
          </div>
        ) : null}
        {status.phase === 'restart-required' ? (
          <div style={ROW_STYLE} role="status">
            <Tag tone="warning">
              {props.t('statusRestart', { version: status.toVersion ?? spec.currentVersion, tag: status.releaseTag ?? '' })}
            </Tag>
            <Button variant="ghost" size="sm" onClick={() => { controller.dismissStatus() }}>{props.t('dismiss')}</Button>
          </div>
        ) : null}
        {status.phase === 'failed' ? (
          <div style={ROW_STYLE} role="alert">
            <p style={ERROR_STYLE}>
              {props.t(status.rolledBack ? 'statusRolledBack' : 'statusFailed', {
                message: status.error ?? 'Unknown error',
              })}
            </p>
            <Button variant="ghost" size="sm" onClick={() => { controller.dismissStatus() }}>{props.t('dismiss')}</Button>
          </div>
        ) : null}
      </section>
    )
  }

  return { UpdateBadge, UpdateActions, UpdateSection }
}

/**
 * Register localized self-update badge, header action, and detail section on a bundle's Plugins page.
 * Effects attach to `ctx`, so disposing the plugin removes every registration automatically.
 * @param ctx - plugin browser context carrying `locale` and `slots`.
 * @param spec - package name, running version, archive prefix, and locale namespace.
 * @returns controller instance for tests or imperative status checks.
 */
export function registerCommunitySelfUpdate(ctx: Context, spec: CommunityUpdateSpec): CommunityUpdateController {
  const ns = spec.localeNamespace as 'communityUpdate.shared'
  const slug = spec.packageName.replace(/^@deepseek-ai\//, '')
  const controller = createCommunityUpdateController(ctx, spec)
  const { UpdateBadge, UpdateActions, UpdateSection } = createDetailComponents(controller, spec)

  ctx.effect(() => () => { controller.dispose() }, `${slug}: update controller`)
  ctx.effect(() => ctx.locale.register(ns, { en: communityUpdateEn, zh: communityUpdateZh }), `${slug}: update locale`)

  ctx.slots.inject('plugins.detail.badge', () => ctx.slots.register({
    name: 'plugins.detail.badge', id: `${slug}-update-badge`, locale: ns,
  }, UpdateBadge))
  ctx.slots.inject('plugins.detail.actions', () => ctx.slots.register({
    name: 'plugins.detail.actions', id: `${slug}-update-actions`, locale: ns,
  }, UpdateActions))
  ctx.slots.inject('plugins.detail.section', () => ctx.slots.register({
    name: 'plugins.detail.section', id: `${slug}-update-section`, locale: ns,
  }, UpdateSection))

  return controller
}
