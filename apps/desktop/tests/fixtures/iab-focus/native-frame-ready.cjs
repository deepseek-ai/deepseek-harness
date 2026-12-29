/**
 * Wait for a guest presentation frame and release its observers before input begins.
 * @param {import('electron').WebContents} guest - The fixture's guest contents.
 * @param {number} timeoutMs - Maximum wait for a nonempty presentation frame.
 * @returns {Promise<import('electron').NativeImage>} The first nonempty frame.
 */
async function waitForGuestFrame(guest, timeoutMs) {
  let timer;
  let subscriptionStarted = false;
  let settled = false;
  let onDestroyed;
  let onRenderGone;
  let failure;
  try {
    return await new Promise((resolve, reject) => {
      const finish = (error, frame) => {
        if (settled) return;
        settled = true;
        if (error) reject(error);
        else resolve(frame);
      };
      onDestroyed = () => finish(Error('Guest was destroyed before presenting a frame'));
      onRenderGone = (_event, details) => finish(Error(`Guest renderer exited before presenting a frame: ${details.reason}`));
      guest.once('destroyed', onDestroyed);
      guest.once('render-process-gone', onRenderGone);
      if (guest.isDestroyed()) {
        onDestroyed();
        return;
      }
      timer = setTimeout(() => finish(Error(`Guest did not present a nonempty frame within ${timeoutMs} ms`)), timeoutMs);
      subscriptionStarted = true;
      guest.beginFrameSubscription(false, (frame) => {
        if (!settled && !frame.isEmpty()) finish(undefined, frame);
      });
      if (!settled) guest.invalidate();
    });
  } catch (error) {
    failure = { error };
    throw error;
  } finally {
    settled = true;
    clearTimeout(timer);
    guest.off('destroyed', onDestroyed);
    guest.off('render-process-gone', onRenderGone);
    if (subscriptionStarted && !guest.isDestroyed()) {
      try {
        guest.endFrameSubscription();
      } catch (error) {
        if (failure) throw new AggregateError([failure.error, error], 'Guest frame readiness and subscription cleanup failed');
        throw error;
      }
    }
  }
}

module.exports = { waitForGuestFrame };
