const assert = require('node:assert/strict');
const { once } = require('node:events');
const { writeSync } = require('node:fs');
const { BrowserWindow } = require('electron');
const { waitForGuestFrame } = require('./native-frame-ready.cjs');

// macOS keeps a hidden window as the key window, and its top-level Page.bringToFront never activates.
const darwin = process.platform === 'darwin';
const switchFd = process.env.IAB_NATIVE_SWITCH_FD;

// The private Mutter session accepts Alt+Esc even when a window has no activation token.
function focusWindow(target) {
  if (switchFd === undefined) target.focus();
  else writeSync(Number(switchFd), 'S');
}

// A timeout leaves delivery unknown; runNativeActivation destroys its windows instead of admitting more input.
async function bounded(promise, label, timeoutMs = 5000) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_resolve, reject) => {
        timer = setTimeout(() => reject(Error(`${label} did not settle within ${timeoutMs} ms; stopping the fixture`)), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function until(label, predicate) {
  const deadline = performance.now() + 5000;
  for (;;) {
    const remaining = deadline - performance.now();
    if (remaining <= 0) throw Error(`${label} was not observed; stopping the fixture`);
    if (await bounded(Promise.resolve().then(predicate), label, remaining)) return;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

const evaluate = (contents, expression) => bounded(contents.executeJavaScript(expression), `Renderer readback ${contents.id}`);
const send = (contents, method, params = {}) => bounded(contents.debugger.sendCommand(method, params), `${method} on ${contents.id}`);
// A display change can deliver its window event after the observable state settles.
const settle = () => new Promise(resolve => setTimeout(resolve, 150));

async function detach(contents) {
  const detached = Promise.withResolvers();
  const onDetached = (_event, reason) => detached.resolve(reason);
  contents.debugger.once('detach', onDetached);
  try {
    contents.debugger.detach();
    const reason = await bounded(detached.promise, `Debugger detach on ${contents.id}`);
    assert.equal(contents.debugger.isAttached(), false);
    return reason;
  } finally {
    contents.debugger.off('detach', onDetached);
  }
}

function composerState(host) {
  return evaluate(host.webContents, `({
    active: document.activeElement.id, value: composer.value,
    start: composer.selectionStart, end: composer.selectionEnd, blurs: window.blurs
  })`);
}

async function hostState(host, witness) {
  const composer = await composerState(host);
  return { focused: host.isFocused(), visible: host.isVisible(), minimized: host.isMinimized(),
    witnessFocused: witness.isFocused(), composer };
}

async function inactiveHostState(host, witness) {
  let state;
  await until('Witness has focus and host is inactive', async () => {
    if (!witness.isFocused()) witness.focus();
    state = await hostState(host, witness);
    return state.witnessFocused && !state.focused && !state.minimized && state.visible;
  });
  return state;
}

function observeWindows(host, witness) {
  const events = [];
  const listeners = [];
  for (const [owner, window] of [['host', host], ['witness', witness]]) {
    for (const event of ['focus', 'blur', 'show', 'hide', 'minimize', 'restore']) {
      const listener = () => events.push({ owner, event });
      window.on(event, listener);
      listeners.push(() => window.off(event, listener));
    }
  }
  return { events, dispose: () => { for (const remove of listeners) remove(); } };
}

/**
 * Check pre-edit state before insertText commits the composition.
 * @param {BrowserWindow} host - Window containing both guests and the composer.
 * @param {Electron.WebContents} guest - Guest with a clicked, empty field.
 * @param {Electron.WebContents} peer - Guest whose input must stay unchanged.
 * @param {(value: object) => void} report - Records the text and selection before commit.
 * @returns {Promise<void>} Resolves when only the target field contains the composition.
 */
async function checkComposition(host, guest, peer, report) {
  const before = await composerState(host);
  const peerBefore = await evaluate(peer, 'field.value');
  await send(guest, 'Input.imeSetComposition', { text: 'pinyin', selectionStart: 1, selectionEnd: 3 });
  await until('Guest receives IME pre-edit text and selection', () =>
    evaluate(guest, "field.value === 'pinyin' && field.selectionStart === 1 && field.selectionEnd === 3"));
  const field = await evaluate(guest, '({ value: field.value, start: field.selectionStart, end: field.selectionEnd })');
  const composer = await composerState(host);
  const peerAfter = await evaluate(peer, 'field.value');
  report({ stage: 'ime-composition', guest: guest.id, field, composer, peerBefore, peerAfter });
  assert.deepEqual(composer, before, 'IME composition changed the host composer');
  assert.equal(peerAfter, peerBefore, 'IME composition reached the other guest');
  assert.deepEqual(field, { value: 'pinyin', start: 1, end: 3 }, 'Guest did not receive the pre-edit text and selection');
}

async function checkChildComposition(guest, report) {
  const url = new URL(guest.getURL());
  url.hostname = 'localhost';
  url.pathname = '/child';
  const attached = Promise.withResolvers();
  const onMessage = (_event, method, params) => {
    if (method === 'Target.attachedToTarget' && params.targetInfo.type === 'iframe') attached.resolve(params.sessionId);
  };
  guest.debugger.on('message', onMessage);
  try {
    await send(guest, 'Target.setAutoAttach', { autoAttach: true, flatten: true, waitForDebuggerOnStart: false });
    await evaluate(guest, `
      field.value = '';
      window.mainComposition = false;
      field.addEventListener('compositionstart', () => { window.mainComposition = true; }, { once: true });
      new Promise(resolve => {
        const child = document.createElement('iframe');
        child.onload = () => resolve(true);
        child.src = ${JSON.stringify(url.href)};
        document.body.append(child);
      })
    `);
    const sessionId = await bounded(attached.promise, 'Child CDP attachment');
    const [child] = guest.mainFrame.frames;
    assert.equal(child.url, url.href);
    assert.notEqual(child.processId, guest.mainFrame.processId);
    const read = async () => {
      const main = await evaluate(guest, '[document.activeElement.id, field.value]');
      const sub = await evaluate(child, '[document.activeElement.id, field.value]');
      return { main, sub };
    };
    const before = await read();
    assert.deepEqual(before, { main: ['field', ''], sub: ['', ''] });
    const compose = (text) => bounded(guest.debugger.sendCommand('Input.imeSetComposition',
      { text, selectionStart: 0, selectionEnd: text.length }, sessionId), 'Child IME composition');
    await compose('oopif-ime');
    const after = await read();
    report({ stage: 'unfocused-child-ime', before, after });
    assert.deepEqual(after, before);
    await evaluate(child, 'field.focus()');
    await until('Child owns input focus', () => evaluate(child, 'document.hasFocus() && document.activeElement === field'));
    await compose('child');
    await until('Child receives session IME input', () => evaluate(child, "field.value === 'child'"));
    assert.equal(await evaluate(guest, 'field.value'), '');
    await compose('');
    await send(guest, 'Input.imeSetComposition', { text: 'root', selectionStart: 0, selectionEnd: 4 });
    await until('Focused child receives root IME input', () => evaluate(child, "field.value === 'root'"));
    assert.equal(await evaluate(guest, 'window.mainComposition'), false);
    assert.equal(await evaluate(guest, 'field.value'), '');
    await compose('');
    await evaluate(guest, 'field.focus()');
    await until('Guest main frame regains focus', () => evaluate(guest, 'document.hasFocus() && document.activeElement === field'));
  } finally {
    guest.debugger.off('message', onMessage);
  }
}

async function checkFocusTeardown(host, witness, guest, report) {
  const focused = () => evaluate(guest, 'document.hasFocus()');
  const emulate = (enabled) => send(guest, 'Emulation.setFocusEmulationEnabled', { enabled });
  await emulate(true);
  await emulate(false);
  assert.equal(await focused(), true);
  assert.equal(host.isFocused(), true);
  focusWindow(witness);
  await until('Previously focused guest loses native focus', async () =>
    witness.isFocused() && !host.isFocused() && !await focused());
  for (const action of ['disable', 'detach']) {
    await emulate(true);
    await until('Background guest has emulated focus', focused);
    if (action === 'detach') await detach(guest);
    else await emulate(false);
    await until(`Background guest loses focus after ${action}`, async () => !await focused());
    const state = { host: host.isFocused(), witness: witness.isFocused(), guest: await focused() };
    report({ stage: 'background-focus-teardown', action, state });
    assert.deepEqual(state, { host: false, witness: true, guest: false });
  }
}

async function rawInput(host, witness, guests, phase, report) {
  for (const [index, guest] of guests.entries()) {
    await evaluate(guest, "field.value = ''");
    const other = guests[1 - index];
    const peerBefore = await evaluate(other, 'field.value');
    const before = await inactiveHostState(host, witness);
    assert.equal(before.composer.active, 'composer');
    const expected = `${phase}-${index}x`;
    const observation = observeWindows(host, witness);
    try {
      await send(guest, 'Input.dispatchMouseEvent', { type: 'mousePressed', x: 25, y: 25, button: 'left', clickCount: 1 });
      await send(guest, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x: 25, y: 25, button: 'left', clickCount: 1 });
      await checkComposition(host, guest, other, report);
      await send(guest, 'Input.insertText', { text: `${phase}-${index}` });
      await send(guest, 'Input.dispatchKeyEvent', { type: 'keyDown', key: 'x', text: 'x', unmodifiedText: 'x', code: 'KeyX', windowsVirtualKeyCode: 88 });
      await send(guest, 'Input.dispatchKeyEvent', { type: 'keyUp', key: 'x', code: 'KeyX', windowsVirtualKeyCode: 88 });
      await until(`${phase} input on guest ${index}`, async () => await evaluate(guest, 'field.value') === expected);
      const value = await evaluate(guest, '({ value: field.value, active: document.activeElement.id, focused: document.hasFocus() })');
      const peerAfter = await evaluate(other, 'field.value');
      const after = await hostState(host, witness);
      report({ stage: 'raw-guest-input', phase, guest: index, before, after, value, peerBefore, peerAfter, events: observation.events });
      assert.equal(value.value, expected);
      assert.equal(value.active, 'field');
      assert.equal(value.focused, true);
      assert.equal(peerAfter, peerBefore, 'Raw input reached the other guest');
      assert.deepEqual(after, before, 'Raw input changed the host or Composer');
      assert.deepEqual(observation.events, [], 'Raw input caused a transient window transition');
    } finally {
      observation.dispose();
    }
  }
}

/**
 * Focus content and hand the foreground back to the witness.
 * macOS activates a window whose content takes focus, so the observation would otherwise start
 * from a foreground state the fixture never intended to create.
 * @param {BrowserWindow} host - Window that owns the Composer.
 * @param {BrowserWindow} witness - Independent window that must hold the foreground.
 * @param {boolean} hiddenHost - Whether the host stays key because it is hidden.
 * @returns {Promise<void>} Resolves once the witness holds the foreground again.
 */
async function seedComposer(host, witness, hiddenHost) {
  if (hiddenHost) return;
  await evaluate(host.webContents, 'composer.focus(); composer.setSelectionRange(2, 8); window.blurs=0');
  if (!darwin) return;
  witness.focus();
  await settle();
  witness.focus();
  await until('Witness regains native focus', () => witness.isFocused() && !host.isFocused());
}

/**
 * Check guest activation and raw input with exclusively owned windows and debugger sessions.
 * @param {string} testUrl - Loopback fixture URL serving an input named field.
 * @param {(value: object) => void} report - Evidence sink for observed native and renderer state.
 * @returns {Promise<void>} Resolves after all observations and owned-window destruction; any unknown delivery stops the fixture.
 */
async function runNativeActivation(testUrl, report) {
  const host = new BrowserWindow({ show: false, webPreferences: { webviewTag: true, backgroundThrottling: false } });
  let witness;
  const errors = [];
  try {
    witness = new BrowserWindow({ show: false, width: 320, height: 200, webPreferences: { backgroundThrottling: false } });
    await bounded(host.loadURL('data:text/html,<input id="composer"><div id="guests"></div>'), 'Activation host load');
    await bounded(witness.loadURL('data:text/html,<input id="sentinel" autofocus>'), 'Activation witness load');
    host.showInactive();
    const attached = [];
    const ids = ['native-A', 'native-B', 'activation-A', 'activation-B'];
    const onAttached = (_event, guest) => attached.push(guest);
    host.webContents.on('did-attach-webview', onAttached);
    try {
      await evaluate(host.webContents, `
        window.blurs = 0;
        composer.addEventListener('blur', () => window.blurs++);
        for (const id of ${JSON.stringify(ids)}) {
          const view = document.createElement('webview');
          view.id = id;
          view.style.cssText = 'width:300px;height:130px;display:block';
          if (id.endsWith('-B')) view.style.cssText += ';position:absolute;opacity:0.001;pointer-events:none';
          view.src = ${JSON.stringify(testUrl)} + id;
          guests.append(view);
        }
      `);
      await until('Four private guests attached', () => attached.length === ids.length);
    } finally {
      host.webContents.off('did-attach-webview', onAttached);
    }
    await until('Private guest pages loaded', () => attached.every(guest => !guest.isLoadingMainFrame()
      && ids.some(id => guest.getURL() === testUrl + id)));
    const byUrl = new Map(attached.map(guest => [guest.getURL(), guest]));
    assert.equal(byUrl.size, ids.length);
    const fixtures = ids.map(id => byUrl.get(testUrl + id));
    for (const [index, guest] of fixtures.entries()) {
      assert.equal(await evaluate(guest, "Boolean(document.querySelector('#field'))"), true);
      const frame = await waitForGuestFrame(guest, 5000);
      report({ stage: 'activation-frame-ready', guest: ids[index], size: frame.getSize() });
      guest.debugger.attach('1.3');
    }
    witness.show();
    witness.focus();
    await until('Witness owns native focus', () => witness.isFocused() && (darwin || !host.isFocused()));
    await settle();
    await evaluate(host.webContents, "composer.value = 'composer stays here'");
    await seedComposer(host, witness, false);

    const guests = fixtures.slice(0, 2);
    const activationGuests = fixtures.slice(2);
    await rawInput(host, witness, guests, 'never-enabled', report);
    for (const guest of guests) {
      await send(guest, 'Emulation.setFocusEmulationEnabled', { enabled: false });
      await until('Disabling without prior emulation clears input focus', async () => !await evaluate(guest, 'document.hasFocus()'));
      await send(guest, 'Emulation.setFocusEmulationEnabled', { enabled: true });
      await until('Enabled emulation restores page focus', () => evaluate(guest, 'document.hasFocus()'));
      await send(guest, 'Emulation.setFocusEmulationEnabled', { enabled: false });
      await until('Disabled emulation releases page focus', async () => !await evaluate(guest, 'document.hasFocus()'));
    }
    await rawInput(host, witness, guests, 'explicitly-disabled', report);
    for (const guest of guests) {
      const reason = await detach(guest);
      await until('Detach after raw input clears page focus', async () => !await evaluate(guest, 'document.hasFocus()'));
      assert.equal(host.isFocused(), false);
      assert.equal(witness.isFocused(), true);
      guest.debugger.attach('1.3');
      report({ stage: 'guest-debugger-reattached', guest: guest.id, reason, attached: guest.debugger.isAttached() });
      assert.equal(guest.debugger.isAttached(), true);
    }
    // A native input can focus a page without enabling persistent focus emulation.
    await rawInput(host, witness, guests, 'reattached', report);

    for (const mode of ['showInactive', 'hidden', 'minimized']) {
      if (!host.isVisible()) host.showInactive();
      await until(`${mode} host displayed`, () => host.isVisible() && !host.isMinimized());
      if (mode === 'hidden') host.hide();
      if (mode === 'minimized') {
        // A minimize issued while the window is still settling is dropped, so retry within a bound.
        const deadline = Date.now() + 3000;
        while (!host.isMinimized() && Date.now() < deadline) {
          host.minimize();
          await new Promise(resolve => setTimeout(resolve, 100));
        }
      }
      if (!witness.isFocused()) witness.focus();
      // A hidden macOS window stays the key window, so that mode waits only on the observable state.
      const hiddenHost = darwin && mode === 'hidden';
      await until(`${mode} host ready`, () => witness.isFocused() && (hiddenHost || !host.isFocused())
        && (mode === 'minimized' ? host.isMinimized() : !host.isMinimized())
        && (mode === 'hidden' ? !host.isVisible() : mode === 'minimized' || host.isVisible()));
      // Restoring a minimized window clears the renderer selection, so every mode reseeds the Composer.
      await seedComposer(host, witness, hiddenHost);
      await settle();
      // Hiding or showing a window can move the foreground back; require the witness to hold it.
      if (!witness.isFocused()) witness.focus();
      await until(`${mode} witness foreground`, () => witness.isFocused() && (hiddenHost || !host.isFocused()));
      // Reading a hidden macOS window's renderer activates that window, so only window state is
      // observed for that mode.
      const snapshot = async () => hiddenHost
        ? { focused: host.isFocused(), visible: host.isVisible(), minimized: host.isMinimized(),
            witnessFocused: witness.isFocused() }
        : await hostState(host, witness);
      for (const [index, guest] of activationGuests.entries()) {
        if (mode !== 'showInactive') {
          // Release page focus from the preceding activation before measuring this window state.
          await send(guest, 'Emulation.setFocusEmulationEnabled', { enabled: true });
          await send(guest, 'Emulation.setFocusEmulationEnabled', { enabled: false });
          await until('Activation guest releases page focus', async () => !await evaluate(guest, 'document.hasFocus()'));
        }
        const before = await snapshot();
        // A hidden macOS window stays key, so that mode checks only the activation side effects.
        assert.equal(before.minimized, mode === 'minimized');
        if (mode !== 'minimized') assert.equal(before.visible, mode !== 'hidden');
        if (!hiddenHost) assert.equal(before.focused, false);
        assert.equal(before.witnessFocused, true);
        const guestFocusedBefore = await evaluate(guest, 'document.hasFocus()');
        assert.equal(guestFocusedBefore, false, 'Activation guest already had page focus');
        const observation = observeWindows(host, witness);
        try {
          await send(guest, 'Page.bringToFront');
          await until('Guest receives logical page focus', () => evaluate(guest, 'document.hasFocus()'));
          const guestFocusedAfter = await evaluate(guest, 'document.hasFocus()');
          const after = await snapshot();
          report({ stage: 'guest-bring-to-front', mode, guest: index, before, after,
            guestFocusedBefore, guestFocusedAfter, events: observation.events });
          assert.equal(guestFocusedAfter, true);
          assert.deepEqual(after, before, `Guest activation changed the ${mode} host`);
          assert.deepEqual(observation.events, [], 'Guest activation caused a transient window transition');
        } finally {
          observation.dispose();
        }
      }
    }

    host.webContents.debugger.attach('1.3');
    const restored = once(host, 'restore');
    host.restore();
    await bounded(restored, 'Host restore');
    await until('Restored host is visible', () => host.isVisible() && !host.isMinimized());
    if (darwin) {
      // macOS can deliver the restore's focus event after the window becomes visible.
      host.focus();
      await until('Restored host takes focus', () => host.isFocused() && !witness.isFocused());
    }
    const beforeTopLevel = await inactiveHostState(host, witness);
    await send(host.webContents, 'Page.bringToFront');
    if (darwin || switchFd !== undefined) {
      // Without a user gesture, macOS and the private Wayland compositor leave the witness active.
      const afterCdP = await hostState(host, witness);
      assert.equal(afterCdP.focused, false);
      assert.equal(afterCdP.witnessFocused, true);
      focusWindow(host.webContents);
      await until('Top-level focus activation', () => host.isFocused() && !witness.isFocused());
      report({ stage: 'top-level-bring-to-front', before: beforeTopLevel, afterCdP,
        after: await hostState(host, witness), activationControl: darwin ? 'WebContents.focus' : 'Alt+Esc' });
    } else {
      await until('Top-level CDP activation', () => host.isFocused() && !witness.isFocused());
      report({ stage: 'top-level-bring-to-front', before: beforeTopLevel, after: await hostState(host, witness) });
    }
    await detach(host.webContents);

    await evaluate(host.webContents, 'composer.focus(); window.blurs=0');
    const guest = guests[0];
    // These once listeners belong to the fixture guest; timeout destroys it before any further input.
    await evaluate(guest, `
      window.nativePointerEvents = [];
      for (const type of ['mousedown', 'mouseup']) {
        document.addEventListener(type, event => window.nativePointerEvents.push({
          type: event.type, trusted: event.isTrusted, target: event.target.id
        }), { once: true, capture: true });
      }
    `);
    const beforePointer = await hostState(host, witness);
    guest.sendInputEvent({ type: 'mouseDown', x: 25, y: 25, button: 'left', clickCount: 1 });
    guest.sendInputEvent({ type: 'mouseUp', x: 25, y: 25, button: 'left', clickCount: 1 });
    await until('Non-CDP pointer delivery', async () => (await evaluate(guest, 'nativePointerEvents')).length === 2);
    const events = await evaluate(guest, 'nativePointerEvents');
    const afterPointer = await hostState(host, witness);
    const pointerTarget = await evaluate(guest, '({ active: document.activeElement.id, focused: document.hasFocus() })');
    report({ stage: 'non-cdp-pointer-focus', before: beforePointer, after: afterPointer, events, target: pointerTarget });
    assert.deepEqual(events, [
      { type: 'mousedown', trusted: true, target: 'field' },
      { type: 'mouseup', trusted: true, target: 'field' },
    ]);
    assert.equal(afterPointer.focused, true);
    assert.equal(afterPointer.composer.active, 'native-A');
    assert.equal(afterPointer.composer.blurs, 1);
    assert.deepEqual(pointerTarget, { active: 'field', focused: true });
    await checkChildComposition(guest, report);
    await checkFocusTeardown(host, witness, guest, report);
  } catch (error) {
    errors.push(error);
  } finally {
    for (const window of [witness, host]) {
      if (window && !window.isDestroyed()) {
        try {
          window.destroy();
        } catch (error) {
          errors.push(error);
        }
      }
    }
  }
  if (errors.length === 1) throw errors[0];
  if (errors.length > 1) throw new AggregateError(errors, 'Native activation checks and cleanup failed');
}

module.exports = { checkComposition, runNativeActivation };
