/**
 * The local execution-host provider as a fixture plugin. A profile row finds a bare package name only through the dsh
 * installation's dependency graph, which reaches `dsh-exec-host` and `dsh-exec-host-policy` through the Execution Host
 * bundle but not `dsh-exec-host-local`; this file imports it from this package's development dependencies.
 */
export * from '@deepseek-ai/dsh-exec-host-local'
