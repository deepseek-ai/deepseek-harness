/**
 * Test-owned React provider row: an in-process page gives the module table the React of the test process, so
 * `@testing-library/react` and the application it drives share one development React whose `act` flushes the
 * application's updates. Product compositions supply the same module ids from the `ui-react` row instead.
 * @module @deepseek-ai/dsh-client-test-runtime/src/assembly/react-test-provider
 */
import * as React from 'react'
import * as ReactJsxRuntime from 'react/jsx-runtime'
import * as ReactDom from 'react-dom'
import * as ReactDomClient from 'react-dom/client'
import * as ReactVirtual from '@tanstack/react-virtual'
import type {
  ClientBundleRegistration, ClientModuleLoaderTarget, WebBootEntry, WebBootGraph,
} from '@deepseek-ai/dsh-client-modules/client'

/** Row id of the test provider; it names no published package. */
export const REACT_TEST_PROVIDER_ID = '@deepseek-ai/dsh-client-ui-react-test'

/** The product row this provider stands in for; only this module names it. */
const PRODUCT_REACT_ROW_ID = '@deepseek-ai/dsh-client-ui-react'

/** Boot row of the test provider; the row is stage-one, as the module system requires of a providing row. */
export const REACT_TEST_PROVIDER_ENTRY: WebBootEntry = {
  id: REACT_TEST_PROVIDER_ID,
  url: `${REACT_TEST_PROVIDER_ID}/client.js`,
  rev: 'test',
  immediately: true,
}

/**
 * Entry registration of the test provider: every provided module id answers with this process's own import
 * namespace. The module system materializes each id on its first request, with this row's `require`.
 */
export const REACT_TEST_PROVIDER_REGISTRATION: ClientBundleRegistration = {
  id: REACT_TEST_PROVIDER_ID,
  factory: () => ({ apply() {} }),
  provides: {
    'react': () => React,
    'react/jsx-runtime': () => ReactJsxRuntime,
    'react-dom': () => ReactDom,
    'react-dom/client': () => ReactDomClient,
    '@tanstack/react-virtual': () => ReactVirtual,
  },
}

/**
 * Mount the test provider on one in-process page: put {@link REACT_TEST_PROVIDER_ENTRY} in the place of the
 * product React row of the boot graph, take that row out of every batch and schedule the provider in its place so no
 * bundle of the product row is fetched, and submit {@link REACT_TEST_PROVIDER_REGISTRATION} to the page's
 * module-loader facade.
 *
 * Test-only. The facade is still in queue mode, so the registration is drained when the shell calls `create()`,
 * beside the parser-preloaded scripts. The provider row is in the graph and stage-one, so the module system accepts
 * its `provides`; its factory is registered before any batch or prefetch reaches the row, so the page loads no script
 * for it, and the batch that names it carries no code for it. Product compositions use the `ui-react` row instead.
 * One page mounts one provider of these ids: a second registration, or the same ids seeded from the shell, is rejected.
 * @param graph - boot graph the page will boot.
 * @param target - the page's `window.__ModuleLoader__` facade, before `create()`.
 * @returns the graph to boot, with the provider row in place of the product row.
 * @throws {Error} when the facade already left queue mode, or the graph has no product React row to replace.
 */
export function mountReactTestProvider(graph: WebBootGraph, target: ClientModuleLoaderTarget): WebBootGraph {
  if (target.mode !== 'queue') throw new Error('client-test-runtime: mount the React test provider before the module system is created')
  const position = graph.entries.findIndex(entry => entry.id === PRODUCT_REACT_ROW_ID)
  if (position === -1) throw new Error(`client-test-runtime: boot graph has no ${PRODUCT_REACT_ROW_ID} row to replace`)
  const entries = [...graph.entries]
  entries[position] = REACT_TEST_PROVIDER_ENTRY
  target.load(REACT_TEST_PROVIDER_REGISTRATION)
  return {
    ...graph,
    entries,
    // Every non-isolated row belongs to a batch, and the row's script must register nothing: the queued factory
    // answers the row before its batch body is consulted.
    batches: graph.batches.map(batch => ({
      ...batch,
      entries: batch.entries.map(id => id === PRODUCT_REACT_ROW_ID ? REACT_TEST_PROVIDER_ID : id),
    })),
  }
}
