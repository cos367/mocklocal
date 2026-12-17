'use strict';
const $ = (s) => document.querySelector(s);
const form = $('#form');
let config = { rules: [], logAll: false };
let status = {};
let selected = null;
const entries = new Map();
let openEntry = null;

const el = (tag, text, cls) => {
  const n = document.createElement(tag);
  if (text !== undefined) n.textContent = text; // textContent only: traffic is untrusted
  if (cls) n.className = cls;
  return n;
};

function showStatus(s) {
  status = s;
  $('#state').textContent = !s.running ? 'Proxy stopped' : s.systemProxy ? `Capturing Mac traffic · :${s.port}` : `Listening on 127.0.0.1:${s.port}`;
  $('#state').classList.toggle('on', s.running);
  $('#proxy').textContent = s.running ? 'Stop proxy' : 'Start proxy';
  $('#system').textContent = s.systemProxy ? 'Stop capturing' : 'Capture Mac traffic';
  $('#trust').textContent = s.trusted ? 'Remove certificate trust' : 'Trust certificate';
  $('#system').disabled = $('#trust').disabled = !s.isMac;
  $('#error').hidden = !s.error;
  $('#error').textContent = s.error || '';
}
const act = async (name, arg) => showStatus(await window.api.call(name, arg));

let saveTimer;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => act('save', config), 350);
}

const current = () => config.rules.find((r) => r.id === selected);

function renderRules() {
  $('#rules').replaceChildren(...config.rules.map((r) => {
    const li = el('li', r.name || 'Untitled rule', `${r.id === selected ? 'selected' : ''} ${r.enabled ? '' : 'off'}`);
    li.append(el('small', `${r.action === 'capture' ? 'capture' : r.status} · ${r.pattern || 'no URL yet'}`));
    li.onclick = () => { selected = r.id; renderRules(); renderForm(); };
    return li;
  }));
}

function renderHint() {
  const r = current();
  let text = '';
  if (r.matchType === 'regex') text = 'Regex rules decrypt HTTPS for every host while enabled.';
  else if (r.pattern && !/^https?:\/\//.test(r.pattern)) text = 'Start with https:// so only that host is decrypted.';
  if (r.matchType === 'regex') { try { new RegExp(r.pattern); } catch { text = 'This regex is not valid.'; } }
  if (r.bodyMatchType === 'regex') { try { new RegExp(r.bodyPattern); } catch { text = 'The body regex is not valid.'; } }
  $('#hint').textContent = text;
  $('#mock').hidden = r.action === 'capture';
}

function renderForm() {
  const r = current();
  form.hidden = !r;
  $('#empty').hidden = !!r;
  if (!r) return;
  for (const field of form.elements) {
    if (!field.name) continue;
    if (field.type === 'checkbox') field.checked = !!r[field.name];
    else if (field.name === 'bodyMatchType') field.value = r.bodyMatchType || 'contains';
    else field.value = r[field.name] ?? '';
  }
  renderHint();
}

form.addEventListener('input', (e) => {
  const r = current();
  const f = e.target;
  r[f.name] = f.type === 'checkbox' ? f.checked : f.type === 'number' ? Number(f.value) : f.value;
  renderRules();
  renderHint();
  save();
});
form.addEventListener('submit', (e) => e.preventDefault());

$('#add').onclick = () => {
  const r = { id: crypto.randomUUID(), name: `Rule ${config.rules.length + 1}`, enabled: true, method: 'ANY', matchType: 'contains', pattern: '', bodyMatchType: 'contains', bodyPattern: '',
    action: 'mock', status: 200, contentType: 'application/json', delayMs: 0, body: '{\n  "mocked": true\n}', headers: '', cors: true };
  config.rules.push(r);
  selected = r.id;
  renderRules(); renderForm(); save();
};
$('#delete').onclick = () => {
  config.rules = config.rules.filter((r) => r.id !== selected);
  selected = config.rules[0]?.id ?? null;
  renderRules(); renderForm(); save();
};

const pretty = (s) => { try { return JSON.stringify(JSON.parse(s), null, 2); } catch { return s || '(empty)'; } };
const headerText = (h) => Object.entries(h || {}).map(([k, v]) => `${k}: ${v}`).join('\n') || '(none)';

function renderDetail() {
  const t = entries.get(openEntry);
  if (!t) return $('#detail').replaceChildren();
  const block = (title, text) => [el('h4', title), el('pre', text)];
  $('#detail').replaceChildren(
    ...block(`${t.method} ${t.status ?? 'pending'}${t.mocked ? ' · replaced' : ''}`, t.url + (t.error ? `\n${t.error}` : '')),
    ...block('Request headers', headerText(t.requestHeaders)),
    ...block('Request body', pretty(t.requestBody)),
    ...block('Response headers', headerText(t.responseHeaders)),
    ...block('Response body', pretty(t.responseBody)));
}

function renderLog() {
  $('#log').replaceChildren(...[...entries.values()].reverse().filter((t) => t.url).map((t) => {
    const li = el('li', `${t.status ?? '…'}  ${t.method}  `, t.id === openEntry ? 'selected' : '');
    if (t.mocked) li.append(el('span', 'MOCK ', 'tag'));
    li.append(t.url);
    li.title = t.url;
    li.onclick = () => { openEntry = t.id; renderLog(); renderDetail(); };
    return li;
  }));
}

let logQueued = false;
window.api.onTraffic((t) => {
  entries.set(t.id, { ...entries.get(t.id), ...t });
  if (entries.size > 500) entries.delete(entries.keys().next().value);
  if (t.id === openEntry) renderDetail();
  if (!logQueued) { logQueued = true; setTimeout(() => { logQueued = false; renderLog(); }, 100); }
});

$('#clear').onclick = () => { entries.clear(); openEntry = null; renderLog(); renderDetail(); };
$('#logAll').onchange = (e) => { config.logAll = e.target.checked; save(); };
$('#proxy').onclick = () => act('proxy', !status.running);
$('#system').onclick = () => act('systemProxy', !status.systemProxy);
$('#trust').onclick = () => act('trust', !status.trusted);
$('#reveal').onclick = () => act('revealCert');
window.api.onRefresh(() => act('status'));

(async () => {
  const data = await window.api.call('load');
  config = { rules: [], logAll: false, ...data.config };
  selected = config.rules[0]?.id ?? null;
  $('#logAll').checked = config.logAll;
  showStatus(data.status);
  renderRules(); renderForm();
})();
