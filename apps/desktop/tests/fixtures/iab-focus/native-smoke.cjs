const { app, BrowserWindow } = require('electron');
const { once } = require('node:events');
const { appendFileSync, mkdirSync } = require('node:fs');
const { join } = require('node:path');
const { createServer } = require('node:http');
const { checkComposition, runNativeActivation } = require('./native-activation.cjs');
const { waitForGuestFrame } = require('./native-frame-ready.cjs');
const root = process.env.IAB_NATIVE_USER_DATA;
if (!root) throw Error('Run this fixture through run-native-smoke.py');
mkdirSync(root, { recursive: true });
const report = (value) => {
  const line = JSON.stringify(value);
  appendFileSync(join(root, 'native.jsonl'), line + '\n');
  console.log(line);
};
report({ stage: 'startup', electron: process.versions.electron });
app.setPath('userData', root);
app.commandLine.appendSwitch('site-per-process');
if (process.platform === 'darwin') app.setActivationPolicy('accessory');
const server = createServer((req, res) => {
  res.setHeader('content-type', 'text/html');
  res.end('<input id="field" style="width:200px;height:40px"><button id="button" onclick="this.textContent=\'clicked\'">button</button><div style="height:1600px"></div>');
});
const failures = [];
let window;
const until = async (predicate) => {
  const deadline = Date.now() + 5000;
  while (!await predicate()) {
    if (Date.now() > deadline) throw Error('timed out waiting for page state');
    await new Promise(resolve => setTimeout(resolve, 20));
  }
};
async function run() {
  await app.whenReady();
  const ready = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  await ready;
  window = new BrowserWindow({show:false, webPreferences:{webviewTag:true,backgroundThrottling:false}});
  await window.loadURL('data:text/html,<input id="composer"><div id="guests"></div>');
  window.showInactive();
  const ids = [];
  window.webContents.on('did-attach-webview', (_e, guest) => ids.push(guest.id));
  const testUrl = `http://127.0.0.1:${server.address().port}/`;
  await window.webContents.executeJavaScript(`
    window.blurs=0;
    composer.addEventListener('blur',()=>window.blurs++);
    for(let id of ['A','B']) {
      const view = document.createElement('webview');
      view.id=id;
      view.style.cssText='width:300px;height:130px;display:block';
      if(id==='B') view.style.cssText+=';position:absolute;opacity:0.001;pointer-events:none';
      view.src=${JSON.stringify(testUrl)}+id;
      guests.append(view);
    }
    composer.focus();
  `);
  await until(() => ids.length === 2);
  const { webContents } = require('electron');
  const [a,b] = ids.map(id => webContents.fromId(id));
  await until(async () => {
    try {
      return await a.executeJavaScript("!!document.querySelector('#field')") && await b.executeJavaScript("!!document.querySelector('#field')");
    } catch { return false; }
  });
  // DOM existence does not establish compositor input routing readiness.
  for (const [index,guest] of [a,b].entries()) {
    const started = performance.now();
    report({stage:'frame-readiness',guest:index});
    const frame = await waitForGuestFrame(guest, 5000);
    report({stage:'frame-ready',guest:index,size:frame.getSize(),elapsedMs:performance.now()-started});
  }
  await window.webContents.executeJavaScript("composer.focus(); window.blurs=0");
  const before = await window.webContents.executeJavaScript("[document.activeElement.id,blurs]");
  for (const [i,guest] of [a,b].entries()) {
    const d=guest.debugger;
    d.attach('1.3');
    await d.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true});
    await d.sendCommand('Input.dispatchMouseEvent',{type:'mousePressed',x:25,y:25,button:'left',clickCount:1});
    await d.sendCommand('Input.dispatchMouseEvent',{type:'mouseReleased',x:25,y:25,button:'left',clickCount:1});
    await checkComposition(window, guest, i === 0 ? b : a, report);
    await d.sendCommand('Input.insertText',{text:i===0?'alpha':'beta'});
    await d.sendCommand('Input.dispatchKeyEvent',{type:'keyDown',key:'x',text:'x',unmodifiedText:'x',code:'KeyX',windowsVirtualKeyCode:88});
    await d.sendCommand('Input.dispatchKeyEvent',{type:'keyUp',key:'x',code:'KeyX',windowsVirtualKeyCode:88});
    await guest.executeJavaScript("Promise.resolve()");
    report({step:i,host:await window.webContents.executeJavaScript("[document.activeElement.id,blurs]"),
      values:await Promise.all([a,b].map(x => x.executeJavaScript("[field.value,document.activeElement.id,document.hasFocus()]"))),
      windowFocused:window.isFocused()});
  }
  const state = { before, host:await window.webContents.executeJavaScript("[document.activeElement.id,blurs]"),
    values:await Promise.all([a,b].map(x => x.executeJavaScript("[field.value,document.activeElement.id,document.hasFocus()]"))) };
  report({done:state});
  if (state.host[0]!=='composer' || state.host[1]!==0) failures.push('composer focus changed');
  if (state.values[0][0]!=='alphax'||state.values[1][0]!=='betax') failures.push('guest input was not isolated');
  await window.webContents.executeJavaScript("composer.focus(); window.blurs=0");
  await a.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:false});
  await until(()=>a.executeJavaScript("!document.hasFocus()"));
  const afterDisable = await a.executeJavaScript('[document.hasFocus(),document.activeElement.id]');
  await a.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true});
  await a.debugger.sendCommand('Input.insertText',{text:'Z'});
  await until(()=>a.executeJavaScript("field.value==='alphaxZ'"));
  await a.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mouseWheel',x:25,y:80,deltaX:0,deltaY:340});
  await until(()=>a.executeJavaScript("scrollY>0"));
  const afterInput = {host:await window.webContents.executeJavaScript("[document.activeElement.id,blurs]"),
    left:await a.executeJavaScript("[field.value,scrollY]"),right:await b.executeJavaScript("[field.value,scrollY]")};
  if (JSON.stringify(afterDisable)!=='[false,"field"]' || JSON.stringify(afterInput.host)!=='["composer",0]'
      || JSON.stringify(afterInput.right)!=='["betax",0]') failures.push('focus reset, raw input or wheel was not isolated');
  for (const guest of [a,b]) guest.debugger.detach();
  await until(()=>b.executeJavaScript("!document.hasFocus()"));
  const afterDetach = await b.executeJavaScript("[document.hasFocus(),document.activeElement.id]");
  if (JSON.stringify(afterDetach)!=='[false,"field"]') failures.push('detaching did not restore page focus');
  report({afterDisable,afterInput,afterDetach});
  const keepAlive = () => { /* Exit only after both fixture lifetimes and server cleanup settle. */ };
  app.on('window-all-closed', keepAlive);
  try {
    window.destroy();
    await runNativeActivation(testUrl, report);
  } finally {
    app.off('window-all-closed', keepAlive);
  }
}
run().catch(e=>{failures.push(String(e));console.error(e.stack)}).finally(async()=>{
  if (window && !window.isDestroyed()) window.destroy();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  report({ failures });
  app.exit(failures.length?1:0);
});
