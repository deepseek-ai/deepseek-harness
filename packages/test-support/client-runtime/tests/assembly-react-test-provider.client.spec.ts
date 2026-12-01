/**
 * The test-side React provider row: a page that mounts it serves this process's React namespaces to the module
 * table, replaces the product React row in place, and refuses a second provider of the same ids.
 */
import * as React from 'react'
import * as ReactJsxRuntime from 'react/jsx-runtime'
import * as ReactDom from 'react-dom'
import * as ReactDomClient from 'react-dom/client'
import * as ReactVirtual from '@tanstack/react-virtual'
import { createClientModuleSystem } from '@deepseek-ai/dsh-client-modules/client'
import type {
  ClientBundleRegistration, ClientModuleLoader, ClientModuleLoaderTarget, WebBootGraph,
} from '@deepseek-ai/dsh-client-modules/client'
import { describe, expect, it } from 'vitest'
import {
  REACT_TEST_PROVIDER_ENTRY, REACT_TEST_PROVIDER_ID, mountReactTestProvider,
} from '../src/assembly/react-test-provider.ts'

const BOOTSTRAP_ID = '@deepseek-ai/dsh-client-modules'
const PRODUCT_ROW = '@deepseek-ai/dsh-client-ui-react'
const CONSUMER = 'test/react-consumer'
const BYSTANDER = 'test/bystander'
const PROVIDED_IDS = ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client', '@tanstack/react-virtual'] as const

/** The modules a consumer's factory received through its `require`, by specifier. */
type Received = Record<string, unknown>

/** A consumer registration whose factory requires the provided ids the way a bundle compiled with externals does. */
function consumerRegistration(received: Received): ClientBundleRegistration {
  return {
    id: CONSUMER,
    factory: (require) => {
      for (const id of PROVIDED_IDS) received[id] = require(id)
      return { apply() {} }
    },
  }
}

/** The page's parser-preloaded graph: the product React row and two plain rows, all in one batch. */
function graph(): WebBootGraph {
  return {
    rev: 'test',
    entries: [
      { id: BOOTSTRAP_ID, url: `plugins/${BOOTSTRAP_ID}/client.js`, rev: 'test' },
      { id: PRODUCT_ROW, url: `plugins/${PRODUCT_ROW}/client.js`, rev: 'test', immediately: true },
      { id: CONSUMER, url: `plugins/${CONSUMER}/client.js`, rev: 'test', external: [...PROVIDED_IDS] },
      { id: BYSTANDER, url: `plugins/${BYSTANDER}/client.js`, rev: 'test' },
    ],
    batches: [{
      phase: 'application',
      url: 'plugins/local.js',
      rev: 'test',
      entries: [BOOTSTRAP_ID, PRODUCT_ROW, CONSUMER, BYSTANDER],
    }],
  }
}

/**
 * Install the page facade the HTML bootstrap owns: registrations queue until the shell calls `create()`, which
 * builds the production module system from them.
 * @returns The facade and the module system once booted.
 */
function installPage(): { target: ClientModuleLoaderTarget; boot: (graph: WebBootGraph) => ClientModuleLoader } {
  const pendingQueue: ClientBundleRegistration[] = []
  const target: ClientModuleLoaderTarget = {
    mode: 'queue',
    pendingQueue,
    load: (registration) => { pendingQueue.push(registration) },
    create: (options) => {
      const system = createClientModuleSystem(target, { id: BOOTSTRAP_ID, exports: {} }, options)
      target.mode = 'live'
      return system
    },
  }
  return { target, boot: booted => target.create({ boot: booted, staticModules: [], loadBundle: () => Promise.resolve() }) }
}

describe('mountReactTestProvider', () => {
  it('answers every provided id with the test process namespace, and the product row no longer boots', async () => {
    const page = installPage()
    const received: Received = {}
    page.target.load(consumerRegistration(received))
    const modules = page.boot(mountReactTestProvider(graph(), page.target))
    // The Loader imports each row, which materializes its factory: the provider's empty body and the consumer's.
    await modules.import(`${REACT_TEST_PROVIDER_ID}/client`, '', {})
    await modules.import(`${CONSUMER}/client`, '', {})
    expect(received['react']).toBe(React)
    expect(received['react/jsx-runtime']).toBe(ReactJsxRuntime)
    expect(received['react-dom']).toBe(ReactDom)
    expect(received['react-dom/client']).toBe(ReactDomClient)
    expect(received['@tanstack/react-virtual']).toBe(ReactVirtual)
    expect(modules.loadCache.get('react')?.ownerId).toBe(REACT_TEST_PROVIDER_ID)
    // The row's plugin body registers nothing of its own; the ids are its whole behavior.
    const provider = modules.loadCache.get(REACT_TEST_PROVIDER_ID)?.exports as { apply(): void }
    provider.apply()
  })

  it('replaces the product row in place, keeps the other rows in order, and schedules the provider where that row was', () => {
    const page = installPage()
    page.target.load(consumerRegistration({}))
    const booted = mountReactTestProvider(graph(), page.target)
    expect(booted.entries).toEqual([
      { id: BOOTSTRAP_ID, url: `plugins/${BOOTSTRAP_ID}/client.js`, rev: 'test' },
      REACT_TEST_PROVIDER_ENTRY,
      { id: CONSUMER, url: `plugins/${CONSUMER}/client.js`, rev: 'test', external: [...PROVIDED_IDS] },
      { id: BYSTANDER, url: `plugins/${BYSTANDER}/client.js`, rev: 'test' },
    ])
    expect(booted.batches).toEqual([{
      phase: 'application',
      url: 'plugins/local.js',
      rev: 'test',
      entries: [BOOTSTRAP_ID, REACT_TEST_PROVIDER_ID, CONSUMER, BYSTANDER],
    }])
    expect(page.target.pendingQueue.map(registration => registration.id)).toEqual([CONSUMER, REACT_TEST_PROVIDER_ID])
  })

  it('keeps every row in a batch, as the boot manifest requires, when the batch only carried the product row', () => {
    const page = installPage()
    const booted = mountReactTestProvider({
      rev: 'test',
      entries: [{ id: PRODUCT_ROW, url: `plugins/${PRODUCT_ROW}/client.js`, rev: 'test', immediately: true }],
      batches: [{ phase: 'application', url: 'plugins/react.js', rev: 'test', entries: [PRODUCT_ROW] }],
    }, page.target)
    expect(booted.batches).toEqual([{
      phase: 'application', url: 'plugins/react.js', rev: 'test', entries: [REACT_TEST_PROVIDER_ID],
    }])
    const modules = page.boot(booted)
    expect(modules.manifest.modules.map(row => row.initialUrl)).toEqual(['plugins/react.js'])
  })

  it('leaves a page without the product row unserved, so its consumer misses the module table', async () => {
    const page = installPage()
    const received: Received = {}
    page.target.load(consumerRegistration(received))
    // The provider mounted and then removed: the page keeps no provider of these ids, as before the mount.
    const booted = mountReactTestProvider(graph(), { ...page.target, mode: 'queue', pendingQueue: [], load: () => {} })
    const modules = page.boot({
      ...booted,
      entries: booted.entries.filter(entry => entry.id !== REACT_TEST_PROVIDER_ID),
      batches: booted.batches.map(batch => ({ ...batch, entries: batch.entries.filter(id => id !== REACT_TEST_PROVIDER_ID) })),
    })
    await expect(modules.import(`${CONSUMER}/client`, '', {})).rejects.toThrow('require("react") missed the module table')
    expect(received).toEqual({})
  })

  it('refuses a second provider of the same page', () => {
    const page = installPage()
    mountReactTestProvider(graph(), page.target)
    const booted = mountReactTestProvider(graph(), page.target)
    expect(() => page.boot(booted))
      .toThrow(`duplicate factory registration for "${REACT_TEST_PROVIDER_ID}"`)
  })

  it('refuses a facade that the module system already replaced, and a graph without the product row', () => {
    const page = installPage()
    page.boot(mountReactTestProvider(graph(), page.target))
    expect(() => mountReactTestProvider(graph(), page.target)).toThrow('mount the React test provider before the module system is created')
    expect(page.target.mode).toBe('live')
    const fresh = installPage()
    expect(() => mountReactTestProvider({ rev: 'test', entries: [], batches: [] }, fresh.target))
      .toThrow(`boot graph has no ${PRODUCT_ROW} row to replace`)
  })
})
