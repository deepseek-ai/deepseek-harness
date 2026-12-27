#!/usr/bin/env node
/** Runs `node --test` with the given arguments, adding the CI results reporter while recording is on. */
import { spawnSync } from 'node:child_process'
import { resultsDirectory } from './results.mjs'

const reporters = resultsDirectory() === undefined
  ? []
  : ['spec', new URL('node-reporter.mjs', import.meta.url).href]
      .flatMap(reporter => [`--test-reporter=${reporter}`, '--test-reporter-destination=stdout'])
const child = spawnSync(process.execPath, ['--test', ...reporters, ...process.argv.slice(2)], { stdio: 'inherit' })
if (child.error !== undefined) throw child.error
process.exitCode = child.status ?? 1
