/**
 * The five source files that provide module ids: each imports its module and exports it as the default export, so the
 * dependency is an ordinary import that TypeScript checks and the build reads. Each case compares the default export
 * with a direct import of the same module.
 */
import { describe, expect, it } from 'vitest'
import * as react from 'react'
import * as jsxRuntime from 'react/jsx-runtime'
import * as reactDom from 'react-dom'
import * as reactDomClient from 'react-dom/client'
import * as reactVirtual from '@tanstack/react-virtual'
import reactProvided from '../src/client/react.ts'
import jsxRuntimeProvided from '../src/client/react-jsx-runtime.ts'
import reactDomProvided from '../src/client/react-dom.ts'
import reactDomClientProvided from '../src/client/react-dom-client.ts'
import reactVirtualProvided from '../src/client/react-virtual.ts'

describe('provided module files', () => {
  it.each([
    ['react', reactProvided, react],
    ['react/jsx-runtime', jsxRuntimeProvided, jsxRuntime],
    ['react-dom', reactDomProvided, reactDom],
    ['react-dom/client', reactDomClientProvided, reactDomClient],
    ['@tanstack/react-virtual', reactVirtualProvided, reactVirtual],
  ])('exports the module %s as its default export', (_id, provided, direct) => {
    expect(provided).toEqual(direct)
  })
})
