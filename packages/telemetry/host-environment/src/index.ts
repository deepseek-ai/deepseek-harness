/**
 * Static host environment metadata helpers.
 * @module @deepseek-ai/dsh-host-environment
 */

export { collectEnvironment, environmentTelemetryFields, type EnvironmentAttributes } from './environment.ts'
export { queryEnvironment, type MissingReason, type QueryOptions, type QueryResult } from './environment-query.ts'
