import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { NS, apply, inject } from '../src/client/index.ts'

describe('@deepseek-ai/dsh-memory/client entry', () => {
  it('registers locale dictionaries and the settings section slot and disposes cleanly', async () => {
    const ctx = new Context()
    const dictionaries = new Map<string, Record<string, Record<string, string>>>()
    const slots = new Map<string, { spec: { label: () => string; id: string; order: number }; component: unknown }>()

    ctx.provide('locale', {
      register(ns: string, dicts: Record<string, Record<string, string>>) {
        dictionaries.set(ns, dicts)
        return () => { dictionaries.delete(ns) }
      },
      bind(ns: string) {
        return (key: string) => dictionaries.get(ns)?.en?.[key] ?? key
      },
    } as never)

    ctx.provide('slots', {
      inject(name: string, register: () => () => void) {
        return register()
      },
      register(spec: { id: string; order: number; label: () => string }, component: unknown) {
        slots.set(spec.id, { spec, component })
        return () => { slots.delete(spec.id) }
      },
    } as never)

    expect(NS).toBe('settings.memory')
    expect(inject).toEqual(['slots', 'locale'])

    const fiber = await ctx.plugin({ name: 'memory-client-test', inject, apply } as never)
    expect(dictionaries.has(NS)).toBe(true)
    const registered = slots.get('memory')
    expect(registered?.spec.order).toBe(95)
    expect(registered?.spec.label()).toBe('Memory')

    await fiber.dispose()
    expect(dictionaries.has(NS)).toBe(false)
    expect(slots.has('memory')).toBe(false)
    await ctx.fiber.dispose()
  })
})
