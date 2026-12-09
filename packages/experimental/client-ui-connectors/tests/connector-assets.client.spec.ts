/** The icon and feature previews the tab packs for each connector are the files that connector's own package publishes. */
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { CONNECTORS } from '../src/client/connectors.ts'

const packed = (path: string): Buffer => readFileSync(new URL(`../src/client/assets/${path}`, import.meta.url))
const published = (id: string, path: string): Buffer => readFileSync(new URL(`../../../connector/${id}/${path}`, import.meta.url))

it.each(CONNECTORS.map(connector => connector.id))('packs the icon and both feature previews of %s byte for byte', (id) => {
  expect(packed(`${id}.svg`).equals(published(id, 'icon.svg'))).toBe(true)
  expect(packed(`previews/${id}.svg`).equals(published(id, 'docs/preview.svg'))).toBe(true)
  expect(packed(`previews/${id}.zh.svg`).equals(published(id, 'docs/preview.zh.svg'))).toBe(true)
})
