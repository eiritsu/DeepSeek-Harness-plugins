import { clientBundle } from '../../client/tsdown.client.ts'

/** Build the Host memory service together with its Settings client page. */
export default clientBundle(import.meta.dirname, ['lib/types/index.js'], { hostPhase: true })
