/** One-shot cold session read through the handle-based persistence seam. */
import { interruptedTurnClosers, SessionLogOffset } from '@deepseek-ai/dsh-session';
/**
 * Read one complete stored session log without retaining write ownership.
 * The backend may import legacy history before returning the read handle.
 * Read the validated contiguous log, close the handle, and append
 * `interruptedTurnClosers` so a log whose writer crashed
 * mid-turn folds as a balanced transcript. Backend failures propagate
 * unmapped — each caller owns its error taxonomy.
 * @param persistence - the mounted persistence service.
 * @param sessionId - the stored session to read.
 * @param signal - optional cancellation for the open and read work.
 * @returns an adoptable seed in a caller-owned outer array, ready for in-place Session restoration.
 */
export async function readColdSessionLog(persistence, sessionId, signal) {
    const options = signal === undefined ? undefined : { signal };
    const handle = await persistence.open(sessionId, 'read', options);
    let read;
    try {
        read = await handle.read(0, undefined, options);
    }
    catch (error) {
        try {
            await handle.close();
        }
        catch (_closeAfterReadFailed) {
            // The read failure is the actionable cause; a close failure on the same broken handle adds nothing.
        }
        throw error;
    }
    await handle.close();
    const { events } = read;
    return {
        eventState: read.eventState,
        header: handle.header,
        inheritedEventCount: handle.inheritedEventCount,
        persistedEventCount: SessionLogOffset(events.length),
        events: [...events, ...interruptedTurnClosers(events)],
    };
}
//# sourceMappingURL=cold-read.js.map