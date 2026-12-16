/**
 * Typecheck every maintained community plugin package face (host, client, and standalone).
 */
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'

const PLUGIN_TSCONFIGS = [
  'packages/util/community-update/tsconfig.json',
  'packages/bundle/purge/tsconfig.json',
  'packages/bundle/calendar/tsconfig.host.json',
  'packages/bundle/calendar/tsconfig.client.json',
  'packages/bundle/community-plugin-catalog/tsconfig.host.json',
  'packages/bundle/community-plugin-catalog/tsconfig.client.json',
  'packages/bundle/community-skill-catalog/tsconfig.host.json',
  'packages/bundle/community-skill-catalog/tsconfig.client.json',
  'packages/bundle/cua-bundle/tsconfig.host.json',
  'packages/bundle/cua-bundle/tsconfig.client.json',
  'packages/bundle/memory/tsconfig.host.json',
  'packages/bundle/memory/tsconfig.client.json',
  'packages/bundle/tools-connections/tsconfig.host.json',
  'packages/bundle/tools-connections/tsconfig.client.json',
  'packages/bundle/im-integration/tsconfig.host.json',
  'packages/bundle/im-integration/tsconfig.client.json',
  'packages/bundle/lark-integration/tsconfig.host.json',
  'packages/bundle/lark-integration/tsconfig.client.json',
]

const tscBin = resolve(process.cwd(), 'node_modules/typescript/bin/tsc')
if (!existsSync(tscBin)) {
  throw new Error(`TypeScript CLI not found at ${tscBin}; run pnpm install first.`)
}

for (const tsconfig of PLUGIN_TSCONFIGS) {
  if (!existsSync(tsconfig)) {
    throw new Error(`Missing configured plugin tsconfig: ${tsconfig}`)
  }
  process.stdout.write(`Typechecking ${tsconfig}...\n`)
  execFileSync(process.execPath, [tscBin, '--noEmit', '-p', tsconfig], { stdio: 'inherit' })
}

process.stdout.write(`Verified ${PLUGIN_TSCONFIGS.length} plugin TypeScript configs.\n`)
