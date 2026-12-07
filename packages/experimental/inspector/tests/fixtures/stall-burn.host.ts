/** Stall timing and a repeated main-thread burn for specs that count captures. */

/**
 * Stall threshold for specs that count captures. Beside concurrent suites the Host pauses on its own for about
 * 150 ms while an Inspector starts, and a lower threshold retains those pauses as captures.
 */
export const TEST_STALL_THRESHOLD_MS = 250

/** Length of one deliberate burn, clear of {@link TEST_STALL_THRESHOLD_MS}. */
export const TEST_BURN_MS = 500

/**
 * Block the Host main thread through `burn` until `captured` holds.
 * The Worker discards a stall during which its own observation was also late, as under heavy test concurrency, so
 * one burn does not guarantee one capture.
 * @param burn - Busy loop whose function name the resulting profile should contain.
 * @param captured - Reports whether the expected capture exists.
 * @param attempts - Burns before giving up.
 */
export async function burnUntilCaptured(
  burn: () => void,
  captured: () => boolean | Promise<boolean>,
  attempts = 4,
): Promise<void> {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    burn()
    const deadline = Date.now() + 2_000
    while (Date.now() < deadline) {
      if (await captured()) return
      await new Promise(resolve => setTimeout(resolve, 50))
    }
  }
  throw new Error(`no stall capture after ${String(attempts)} burns`)
}
