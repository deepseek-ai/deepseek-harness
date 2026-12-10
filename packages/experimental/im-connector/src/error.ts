/** Typed failures of connector bot operations. */
export class ImConnectorError extends Error {
  /**
   * @param code - `configuration` for an invalid request, `conflict` for a bot that already exists, `not-found` for an
   *   unknown bot, `unavailable` for a platform that is not registered.
   * @param message - what failed, naming the bot or platform.
   * @param options - the underlying cause, when one exists.
   */
  constructor(readonly code: 'configuration' | 'conflict' | 'not-found' | 'unavailable', message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'ImConnectorError'
  }
}
