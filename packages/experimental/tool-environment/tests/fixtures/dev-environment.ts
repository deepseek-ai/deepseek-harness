/**
 * The local environment provider as a fixture plugin. A profile row finds a bare package name only through the dsh
 * installation's dependency graph, which reaches `dsh-environment` and `dsh-tool-environment` through the Environment
 * bundle but not `dsh-environment-local`; this file imports it from this package's development dependencies.
 */
export * from '@deepseek-ai/dsh-environment-local'
