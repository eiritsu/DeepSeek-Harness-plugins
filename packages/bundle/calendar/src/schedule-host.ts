/** Schedule API selection for the source checkout and the published Hosts. */
import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ScheduleDeliveryReceipt, ScheduleId } from '@deepseek-ai/dsh-schedule/client'
import type { CalendarScheduleRecord, CalendarTaskSelector, CalendarTimingChange } from './types.ts'

/** Request timing tags shared by both published Schedule services. */
type Timing = CalendarTimingChange | { readonly kind: 'after'; readonly after_seconds: number }

type ScheduleCatalogFields = {
  readonly target: { readonly kind: 'session' | 'new_once'; readonly sessionId: SessionId } | { readonly kind: 'new' }
  readonly status: 'active' | 'paused' | 'ended'
  readonly involvedSessionIds: readonly SessionId[]
  readonly lastDelivery?: ScheduleDeliveryReceipt
  readonly createdAt?: string
  readonly updatedAt?: string
  readonly executionActive?: true
  readonly deliveryFloorEndsAt?: string
}

/** Flat task record with the published Schedule service metadata. */
export type SharedScheduleEntry = CalendarScheduleRecord & ScheduleCatalogFields

type EditMiss = { readonly id: ScheduleId; readonly code: 'schedule_not_found' | 'schedule_conflict' }
type EditResult = SharedScheduleEntry | EditMiss | { readonly id: ScheduleId; readonly deleted: true }
type EditRequest = { readonly id: ScheduleId; readonly expectedUpdatedAt: string | null } & (
  | { readonly action: 'update'; readonly patch: { readonly title?: string; readonly prompt?: string; readonly timing?: Timing } }
  | { readonly action: 'delete' }
)

/** Published Schedule methods used by Calendar. Both releases expose edit and its Remote form. */
interface SharedSchedule {
  create(request: {
    readonly title: string
    readonly prompt: string
    readonly timing: Timing
    readonly target: { readonly kind: 'session'; readonly sessionId: SessionId }
  }): Promise<SharedScheduleEntry>
  catalog(): Promise<SharedScheduleEntry[]>
  view(request: { readonly id: ScheduleId }): Promise<SharedScheduleEntry | Pick<EditMiss, 'id'> & { readonly code: 'schedule_not_found' }>
  edit(request: EditRequest): Promise<EditResult>
}

/** Supported Schedule APIs; the source checkout predates the published Host-wide API. */
export type CalendarSchedule =
  | { readonly kind: 'session'; readonly service: Context['schedule'] }
  | { readonly kind: 'shared'; readonly service: SharedSchedule }

function hasSharedSchedule(service: object): service is SharedSchedule {
  return 'edit' in service && typeof service.edit === 'function'
    && 'remoteEdit' in service && typeof service.remoteEdit === 'function'
}

/**
 * Select the API before writing so a rejected request cannot trigger a second mutation.
 * @param ctx - Host context; Schedule need not be mounted.
 * @returns The mounted service and its API, or undefined when omitted.
 */
export function calendarSchedule(ctx: Context): CalendarSchedule | undefined {
  const service = ctx.get('schedule')
  if (service === undefined) return undefined
  const candidate: object = service
  if (hasSharedSchedule(candidate)) return { kind: 'shared', service: candidate }
  return { kind: 'session', service }
}

/**
 * Convert the single validated Calendar selector to a published Schedule timing request.
 * @param request - Calendar timing selectors.
 * @returns The single selector with its native timing tag, or undefined if ambiguous or absent.
 */
export function scheduleTiming(request: CalendarTaskSelector): Timing | undefined {
  const selectors = [
    request.at === undefined ? undefined : { kind: 'at', at: request.at },
    request.after_seconds === undefined ? undefined : { kind: 'after', after_seconds: request.after_seconds },
    request.every_seconds === undefined ? undefined : { kind: 'every', every_seconds: request.every_seconds },
    request.daily === undefined ? undefined : { kind: 'daily', daily: request.daily },
    request.weekly === undefined ? undefined : { kind: 'weekly', weekly: request.weekly },
    request.cron === undefined ? undefined : { kind: 'cron', cron: request.cron },
  ] as const satisfies readonly (Timing | undefined)[]
  const selected = selectors.filter(item => item !== undefined)
  return selected.length === 1 ? selected[0] : undefined
}
