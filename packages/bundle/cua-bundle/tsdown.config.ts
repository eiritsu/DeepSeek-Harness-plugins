import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { clientBundle } from '../../client/tsdown.client.ts'
import { WorkspaceTypertGenerator } from '@deepseek-ai/dsh-typert-generator/src/workspace.ts'
import manifest from './package.json' with { type: 'json' }

const packageDir = import.meta.dirname
const workspaceDir = resolve(packageDir, '../../..')

function writeRemote(): void {
  const generator = new WorkspaceTypertGenerator(workspaceDir, { checkDiagnostics: false })
  const [host] = generator.generate([manifest.name], ['host'])
  if (!host?.remote) throw new Error(`Missing ${manifest.name} Host Remote contribution`)
  writeFileSync(resolve(packageDir, 'lib/typert.host.js'), host.js)
  writeFileSync(resolve(packageDir, 'lib/typert.host.d.ts'), host.dts)
  writeFileSync(resolve(packageDir, 'lib/typert.remote-client.js'), host.remote.js)
  writeFileSync(resolve(packageDir, 'lib/typert.remote-client.d.ts'), host.remote.dts)
  writeFileSync(resolve(packageDir, 'lib/typert.remote-client.d.ts.map'), host.remote.dtsMap)
}

/** Build the CUA bundle package with its Host plugin and permission Client. */
export default clientBundle(packageDir, ['lib/types/index.js'], {
  hostPhase: true,
  lib: { plugins: [{ name: 'community-cua-remote', writeBundle: writeRemote }] },
})
