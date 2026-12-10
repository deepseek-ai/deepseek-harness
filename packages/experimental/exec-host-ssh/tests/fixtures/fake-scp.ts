/** Record the SCP invocation and simulate a successful copy, a partial failure, or a stalled transfer. */
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs'

const [statePath, ...args] = process.argv.slice(2)
const state = JSON.parse(readFileSync(statePath!, 'utf8')) as { readonly scpOutcome?: 'partial' | 'signal' | 'hold' }
const separator = args.indexOf('--')
const [source, target] = args.slice(separator + 1)
writeFileSync(`${statePath!}.scp`, JSON.stringify(args))
const path = (value: string): string => value.startsWith('/') ? value : value.slice(value.indexOf(':') + 1)
// With -vvv, print the SFTP records of a two-chunk transfer among debug output a parser does not know.
if (args.includes('-vvv')) {
  process.stderr.write([
    'Executing: program /usr/bin/ssh host box, user (unspecified), command sftp',
    'debug1: Connecting to host', 'debug3: an unrecognized record 7',
    ...source!.startsWith('/')
      ? ['debug3: In write loop, ack for 4 3 bytes at 0', 'debug3: In write loop, ack for 5 2 bytes at 3']
      : ['debug3: Received data 0 -> 2', 'debug3: Received data 3 -> 4'],
    '',
  ].join('\n'))
}
if (state.scpOutcome === undefined) {
  const sourcePath = source!.startsWith('/') ? source! : path(source!).replaceAll(/\\([\\[*?])/g, '$1')
  copyFileSync(sourcePath, path(target!))
} else {
  writeFileSync(path(target!), 'partial data')
  if (state.scpOutcome === 'partial') {
    process.stderr.write('secure copy failed after writing\n')
    process.exitCode = 17
  } else if (state.scpOutcome === 'signal') {
    process.kill(process.pid, 'SIGTERM')
  } else {
    writeFileSync(`${statePath!}.started`, String(process.pid))
    setInterval(() => {}, 10_000)
  }
}
