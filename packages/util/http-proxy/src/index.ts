/**
 * Applies the launch environment's proxy policy process-wide through the undici dispatcher. Callers with
 * custom transports or child processes can resolve the same policy explicitly.
 * @see [Writing a new outbound call](../README.md#writing-a-new-outbound-call)
 * @module @deepseek-ai/dsh-http-proxy
 */

export {
  clearedProxyEnv,
  createRouteDispatcher,
  installProxyFromEnvironment,
  proxyEnvironmentForChild,
  proxyRouteFor,
  type DispatcherOptions,
  type ProxyRoute,
} from './install.ts'
