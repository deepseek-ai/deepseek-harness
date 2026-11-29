/**
 * Source-only platform registrations for in-process browser assembly tests: exactly the modules the shell seeds,
 * Cordis, Zod, and the `staticLinked` client-store. Every other platform module, React among them, arrives from a
 * Client row of the page's own composition; a page that resolves those rows through the module table registers them,
 * as production does, and a page that needs the test process's React mounts the test runtime's provider row.
 *
 * `packages/client/web/tests/source-static-modules.client.ts` holds an identical copy:
 * a TypeScript test project cannot include a file outside its `rootDir`, so the `apps/web` project and
 * the package test projects each need their own. Change both together.
 */
import * as Cordis from '@deepseek-ai/cordis'
import * as Zod from 'zod'
import * as ClientStore from '@deepseek-ai/dsh-client-store'
import type { ClientModuleCreateOptions } from '@deepseek-ai/dsh-client-modules/client'
import type { PlatformModule } from '@deepseek-ai/dsh-client-web/src/platform.ts'

/**
 * Adapt source namespaces to the module registration protocol without compiled metadata.
 * @returns Registrations retaining the real source module namespace identities.
 */
export function getStaticModules(): ClientModuleCreateOptions['staticModules'] {
  const sources = {
    '@deepseek-ai/cordis': Cordis,
    'zod': Zod,
    '@deepseek-ai/dsh-client-store': ClientStore,
  } satisfies Partial<Record<PlatformModule, Record<string, unknown>>>
  return Object.entries(sources).map(([id, exports]) => ({ id, factory: () => exports }))
}
