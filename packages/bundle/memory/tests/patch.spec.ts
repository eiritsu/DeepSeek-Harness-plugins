import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import yaml from 'js-yaml'
import { Config } from '../src/config.ts'
import { MEMORY_ROW_ID } from '../src/index.ts'

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), '..')

describe('cordis.patch.yml', () => {
  it('inserts the memory row with schema-valid defaults', async () => {
    const raw = await readFile(join(packageRoot, 'cordis.patch.yml'), 'utf8')
    const patches = yaml.load(raw) as Array<{ insert?: Array<{ id?: string; name?: string; config?: Record<string, unknown> }> }>
    const inserts = patches.flatMap(entry => entry.insert ?? [])
    const row = inserts.find(entry => entry.id === MEMORY_ROW_ID)
    expect(row).toBeDefined()
    expect(row?.name).toBe('@deepseek-ai/dsh-memory')
    const parsed = Config(row?.config ?? {})
    expect(parsed.captureEnabled).toBe(true)
    expect(parsed.extractionEnabled).toBe(true)
    expect(parsed.recallEnabled).toBe(true)
    expect(parsed.toolsEnabled).toBe(true)
  })
})
