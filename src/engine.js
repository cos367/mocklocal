'use strict';
// Proxy + rule engine. Plain Node (no Electron) so it can be tested on its own.
const mockttp = require('mockttp');
const { EventEmitter } = require('node:events');

const BODY_LIMIT = 200_000;

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function urlMatches(rule, url) {
  const p = (rule.pattern || '').trim();
  if (!p) return false;
  if (rule.matchType === 'exact') return url === p;
  if (rule.matchType === 'wildcard') return new RegExp('^' + p.split('*').map(escapeRe).join('.*') + '$', 'i').test(url);
  if (rule.matchType === 'regex') {
    try { return new RegExp(p).test(url); } catch { return false; }
  }
  return url.includes(p); // contains
}

const methodMatches = (rule, method) => !rule.method || rule.method === 'ANY' || rule.method === method;
const isPreflight = (req) => req.method === 'OPTIONS' && !!req.headers['access-control-request-method'];

function bodyMatches(rule, body) {
  const p = rule.bodyPattern;
  if (!p) return true;
  if (rule.bodyMatchType === 'regex') {
    try { return new RegExp(p).test(body); } catch { return false; }
  }
  return body.includes(p);
}

/** The full decoded request body; only used for matching. */
const requestText = async (req) => {
  try { return (await req.body.getText()) ?? ''; } catch { return ''; }
};

/**
 * First enabled "mock" rule that applies to this request, or undefined.
 * A preflight carries no body, so rules with a body condition leave it to the real server.
 */
function findMock(rules, req, body = '') {
  return rules.find((r) => r.enabled && r.action !== 'capture' && urlMatches(r, req.url) && bodyMatches(r, body) &&
    (methodMatches(r, req.method) ||
      (r.cors && !r.bodyPattern && isPreflight(req) && methodMatches(r, req.headers['access-control-request-method']))));
}

/** Which hosts need TLS decryption. Returns null when that can't be worked out (= decrypt all). */
function interceptHosts(rules) {
  const hosts = new Set();
  for (const r of rules) {
    if (!r.enabled || !(r.pattern || '').trim()) continue;
    if (r.matchType === 'regex') return null;
    const m = /^(https?):\/\/(\[[^\]]+\]|[^/:?#]+)/i.exec(r.pattern.trim());
    if (m) { if (m[1].toLowerCase() === 'https') hosts.add(m[2].toLowerCase()); continue; }
    const bare = /^([a-z0-9*-]+(\.[a-z0-9*-]+)+)([/:?]|$)/i.exec(r.pattern.trim());
    if (bare && r.matchType === 'contains') { hosts.add(bare[1].toLowerCase()); continue; }
    return null;
  }
  return [...hosts].sort();
}

function buildResponse(rule, req) {
  const headers = {};
  const origin = req.headers.origin;
  if (rule.cors && origin) {
    headers['access-control-allow-origin'] = origin;
    headers['access-control-allow-credentials'] = 'true';
    headers.vary = 'Origin';
  }
  if (rule.cors && isPreflight(req)) {
    headers['access-control-allow-methods'] = req.headers['access-control-request-method'];
    if (req.headers['access-control-request-headers']) {
      headers['access-control-allow-headers'] = req.headers['access-control-request-headers'];
    }
    return { statusCode: 204, headers };
  }
  const statusCode = Number(rule.status) || 200;
  const body = [204, 205, 304].includes(statusCode) ? '' : String(rule.body ?? '');
  headers['content-type'] = rule.contentType || 'application/json';
  headers['cache-control'] = 'no-store';
  headers['content-length'] = String(Buffer.byteLength(body));
  for (const line of String(rule.headers || '').split('\n')) {
    const i = line.indexOf(':');
    if (i > 0) headers[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
  }
  return { statusCode, headers, body };
}

async function bodyText(body) {
  try {
    const text = (await body.getText()) ?? '';
    return text.length > BODY_LIMIT ? text.slice(0, BODY_LIMIT) + '\n… truncated' : text;
  } catch { return '(could not decode body)'; }
}

class Engine extends EventEmitter {
  constructor({ ca, port = 8899, proxyOptions = {} }) {
    super();
    Object.assign(this, { ca, port, proxyOptions, rules: [], logAll: false, server: null });
    this.hostsKey = '';
    this.queue = Promise.resolve();
  }

  get running() { return !!this.server; }

  start() { return this._serial(() => this._start()); }
  stop() { return this._serial(() => this._stop()); }

  /** Rules apply immediately. The proxy restarts only if the set of decrypted hosts changed. */
  setRules(rules) {
    this.rules = rules;
    return this._serial(async () => {
      if (this.server && JSON.stringify(interceptHosts(this.rules)) !== this.hostsKey) {
        await this._stop();
        await this._start();
      }
    });
  }

  _serial(fn) {
    const run = this.queue.then(fn);
    this.queue = run.catch(() => {});
    return run;
  }

  async _start() {
    if (this.server) return;
    const hosts = interceptHosts(this.rules);
    const https = { key: this.ca.key, cert: this.ca.cert };
    if (hosts) https.tlsInterceptOnly = hosts.map((hostname) => ({ hostname }));
    const server = mockttp.getLocal({ https, cors: false, recordTraffic: false });

    await server.forAnyRequest()
      .matching(async (req) => !!findMock(this.rules, req, await requestText(req)))
      .always()
      .thenCallback(async (req) => {
        const rule = findMock(this.rules, req, await requestText(req));
        if (!rule) return { statusCode: 502, body: 'Rule changed while request was in flight' };
        if (rule.delayMs > 0) await new Promise((r) => setTimeout(r, Number(rule.delayMs)));
        return buildResponse(rule, req);
      });
    await server.forUnmatchedRequest().thenPassThrough(this.proxyOptions);
    await server.forAnyWebSocket().thenPassThrough(this.proxyOptions);

    const seen = new Set();
    await server.on('request', async (req) => {
      const body = await requestText(req);
      const matched = this.rules.find((r) => r.enabled && urlMatches(r, req.url) && bodyMatches(r, body));
      if (!matched && !this.logAll) return;
      seen.add(req.id);
      const mocked = !!findMock(this.rules, req, body);
      this.emit('traffic', {
        id: req.id, time: Date.now(), method: req.method, url: req.url, mocked,
        rule: matched?.name || '', requestHeaders: req.headers, requestBody: await bodyText(req.body),
      });
    });
    await server.on('response', async (res) => {
      if (!seen.delete(res.id)) return;
      this.emit('traffic', {
        id: res.id, status: res.statusCode, responseHeaders: res.headers,
        responseBody: await bodyText(res.body),
      });
    });
    await server.on('abort', (req) => {
      if (seen.delete(req.id)) this.emit('traffic', { id: req.id, status: 'aborted', error: req.error?.message });
    });

    await server.start(this.port);
    this.server = server;
    this.hostsKey = JSON.stringify(hosts);
  }

  async _stop() {
    const server = this.server;
    this.server = null;
    if (server) await server.stop();
  }
}

module.exports = { Engine, urlMatches, findMock, interceptHosts, buildResponse };
