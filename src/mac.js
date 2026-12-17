'use strict';
// macOS integration: system proxy and certificate trust.
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const run = (cmd, args) => new Promise((resolve, reject) => {
  execFile(cmd, args, (err, stdout, stderr) => err ? reject(new Error((stderr || stdout || err.message).trim())) : resolve(stdout));
});
const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

/** Run a shell script; if macOS refuses, ask for the admin password and retry. */
async function shell(script) {
  try { return await run('/bin/sh', ['-ec', script]); } catch {
    const apple = `do shell script ${JSON.stringify('set -e\n' + script)} with administrator privileges`;
    return run('/usr/bin/osascript', ['-e', apple]);
  }
}

const NS = '/usr/sbin/networksetup';

async function services() {
  const out = await run(NS, ['-listallnetworkservices']);
  return out.split('\n').slice(1).filter((s) => s && !s.startsWith('*'));
}

async function readProxy(kind, service) {
  const out = await run(NS, [`-get${kind}`, service]);
  const field = (n) => (new RegExp(`^${n}: (.*)$`, 'm').exec(out) || [])[1] || '';
  return { enabled: field('Enabled') === 'Yes', server: field('Server'), port: field('Port') };
}

async function enableProxy(port, backupFile) {
  const list = await services();
  // Keep the first backup: if we crashed earlier, the current settings are ours.
  if (!fs.existsSync(backupFile)) {
    const backup = [];
    for (const s of list) {
      backup.push({ service: s, webproxy: await readProxy('webproxy', s), securewebproxy: await readProxy('securewebproxy', s) });
    }
    fs.writeFileSync(backupFile, JSON.stringify(backup, null, 2));
  }
  await shell(list.map((s) =>
    `${NS} -setwebproxy ${q(s)} 127.0.0.1 ${port}\n${NS} -setsecurewebproxy ${q(s)} 127.0.0.1 ${port}`).join('\n'));
}

async function restoreProxy(backupFile) {
  if (!fs.existsSync(backupFile)) return;
  const lines = [];
  for (const entry of JSON.parse(fs.readFileSync(backupFile, 'utf8'))) {
    for (const kind of ['webproxy', 'securewebproxy']) {
      const p = entry[kind];
      if (p.server && p.port !== '0') lines.push(`${NS} -set${kind} ${q(entry.service)} ${q(p.server)} ${q(p.port)}`);
      lines.push(`${NS} -set${kind}state ${q(entry.service)} ${p.enabled ? 'on' : 'off'}`);
    }
  }
  await shell(lines.join('\n'));
  fs.rmSync(backupFile);
}

const keychain = () => path.join(os.homedir(), 'Library/Keychains/login.keychain-db');

const isTrusted = (certFile) =>
  run('/usr/bin/security', ['verify-cert', '-c', certFile, '-p', 'ssl', '-L']).then(() => true, () => false);

const trustCert = (certFile) =>
  run('/usr/bin/security', ['add-trusted-cert', '-r', 'trustRoot', '-p', 'ssl', '-k', keychain(), certFile]);

async function untrustCert(certFile) {
  await run('/usr/bin/security', ['remove-trusted-cert', certFile]);
}

module.exports = { enableProxy, restoreProxy, isTrusted, trustCert, untrustCert };
