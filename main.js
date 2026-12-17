'use strict';
const { app, BrowserWindow, ipcMain, shell, dialog } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const mockttp = require('mockttp');
const { Engine } = require('./src/engine');
const mac = require('./src/mac');

const PORT = 8899;
const isMac = process.platform === 'darwin';
let win, engine, files, systemProxy = false;

async function loadCa() {
  if (!fs.existsSync(files.cert) || !fs.existsSync(files.key)) {
    const ca = await mockttp.generateCACertificate({ subject: { commonName: 'MockLocal CA', organizationName: 'MockLocal' } });
    fs.writeFileSync(files.key, ca.key, { mode: 0o600 });
    fs.writeFileSync(files.cert, ca.cert);
  }
  return { key: fs.readFileSync(files.key, 'utf8'), cert: fs.readFileSync(files.cert, 'utf8') };
}

const loadConfig = () => {
  try { return JSON.parse(fs.readFileSync(files.config, 'utf8')); } catch { return { rules: [], logAll: false }; }
};

async function status() {
  return {
    running: engine.running, port: PORT, systemProxy, isMac, certFile: files.cert,
    trusted: isMac ? await mac.isTrusted(files.cert) : false,
  };
}

async function setSystemProxy(on) {
  if (!isMac) throw new Error('System proxy control is only available on macOS');
  if (on) {
    await engine.start();
    await mac.enableProxy(PORT, files.backup);
  } else {
    await mac.restoreProxy(files.backup);
  }
  systemProxy = on;
}

// Every action returns the fresh status, plus an error message when it failed.
const handle = (name, fn) => ipcMain.handle(name, async (_e, arg) => {
  let error;
  try { await fn(arg); } catch (e) {
    error = e.code === 'EADDRINUSE' ? `Port ${PORT} is already in use. Is MockLocal already open?` : e.message;
  }
  return { ...(await status()), error };
});

async function ready() {
  const dir = app.getPath('userData');
  fs.mkdirSync(dir, { recursive: true });
  files = {
    cert: path.join(dir, 'ca.pem'), key: path.join(dir, 'ca.key'),
    config: path.join(dir, 'rules.json'), backup: path.join(dir, 'proxy-backup.json'),
  };
  engine = new Engine({ ca: await loadCa(), port: PORT });
  const config = loadConfig();
  engine.logAll = !!config.logAll;
  await engine.setRules(config.rules || []);
  engine.on('traffic', (t) => win && !win.isDestroyed() && win.webContents.send('traffic', t));

  // A leftover backup means we didn't shut down cleanly: put the network back.
  if (isMac && fs.existsSync(files.backup)) await mac.restoreProxy(files.backup).catch(() => {});

  ipcMain.handle('load', async () => ({ config: loadConfig(), status: await status() }));
  handle('save', async (next) => {
    fs.writeFileSync(files.config, JSON.stringify(next, null, 2));
    engine.logAll = !!next.logAll;
    await engine.setRules(next.rules);
  });
  handle('status', async () => {});
  handle('proxy', async (on) => {
    if (on) return engine.start();
    if (systemProxy) await setSystemProxy(false);
    await engine.stop();
  });
  handle('systemProxy', setSystemProxy);
  handle('trust', async (on) => (on ? mac.trustCert(files.cert) : mac.untrustCert(files.cert)));
  handle('revealCert', async () => shell.showItemInFolder(files.cert));

  win = new BrowserWindow({
    width: 1180, height: 780, minWidth: 900, minHeight: 560, title: 'MockLocal',
    webPreferences: { preload: path.join(__dirname, 'preload.js') },
  });
  await win.loadFile(path.join(__dirname, 'ui/index.html'));

  try { await engine.start(); } catch (e) { dialog.showErrorBox('Proxy did not start', e.message); }
  win.webContents.send('refresh');
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => win?.focus());
  app.whenReady().then(ready);
}

app.on('window-all-closed', () => app.quit());

let cleaned = false;
app.on('before-quit', async (event) => {
  if (cleaned || !engine) return;
  event.preventDefault();
  try {
    if (systemProxy) await setSystemProxy(false);
  } catch (e) {
    dialog.showErrorBox('Could not restore proxy settings',
      `${e.message}\n\nTurn them off in System Settings > Network > Details > Proxies.`);
  }
  await engine.stop().catch(() => {});
  cleaned = true;
  app.quit();
});
