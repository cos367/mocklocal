'use strict';
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const https = require('node:https');
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const mockttp = require('mockttp');
const { Engine, interceptHosts, urlMatches } = require('../src/engine');

const curl = (args) => new Promise((resolve, reject) =>
  execFile('curl', ['-sS', '-i', '--noproxy', '', '--max-time', '10', ...args], (e, out, err) => (e ? reject(new Error(err)) : resolve(out))));

test('matching and host selection', () => {
  assert.ok(urlMatches({ matchType: 'wildcard', pattern: 'https://a.com/*/x' }, 'https://a.com/1/x'));
  assert.ok(!urlMatches({ matchType: 'wildcard', pattern: 'https://a.com/x' }, 'https://aXcom/x'));
  assert.ok(!urlMatches({ matchType: 'regex', pattern: '(' }, 'https://a.com'));
  assert.deepStrictEqual(interceptHosts([{ enabled: true, pattern: 'https://API.a.com:8443/x' }]), ['api.a.com']);
  assert.deepStrictEqual(interceptHosts([]), []);
  assert.strictEqual(interceptHosts([{ enabled: true, pattern: '/users', matchType: 'contains' }]), null);
});

test('proxy mocks matching HTTPS/HTTP and passes the rest through', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ml-'));
  const ca = await mockttp.generateCACertificate();
  const caFile = path.join(dir, 'ca.pem');
  fs.writeFileSync(caFile, ca.cert);

  const plain = http.createServer((q, s) => s.end('real http'));
  const secure = https.createServer({ key: ca.key, cert: ca.cert }, (q, s) => s.end('real https'));
  await new Promise((r) => plain.listen(0, r));
  await new Promise((r) => secure.listen(0, r));

  const engine = new Engine({ ca, port: 18899, proxyOptions: { ignoreHostHttpsErrors: true } });
  t.after(async () => { await engine.stop(); plain.close(); secure.close(); });

  const base = `http://127.0.0.1:${plain.address().port}`;
  const rule = { enabled: true, matchType: 'contains', method: 'GET', cors: true, status: 503, body: '{"down":true}', headers: 'retry-after: 30' };
  await engine.setRules([{ ...rule, pattern: 'https://api.mocked.test/users' }, { ...rule, pattern: `${base}/mock` }]);
  await engine.start();
  const seen = new Map();
  engine.on('traffic', (e) => seen.set(e.id, { ...seen.get(e.id), ...e }));
  const proxy = ['-x', 'http://127.0.0.1:18899', '--cacert', caFile];

  const mocked = await curl([...proxy, 'https://api.mocked.test/users']);
  assert.match(mocked, /503/);
  assert.match(mocked, /retry-after: 30/);
  assert.match(mocked, /\{"down":true\}/);

  const preflight = await curl([...proxy, '-X', 'OPTIONS', '-H', 'origin: https://app.test', '-H', 'access-control-request-method: GET', 'https://api.mocked.test/users']);
  assert.match(preflight, /204/);
  assert.match(preflight, /access-control-allow-origin: https:\/\/app\.test/);

  assert.match(await curl([...proxy, `${base}/mock`]), /503/);
  assert.match(await curl([...proxy, `${base}/other`]), /real http/);
  assert.match(await curl([...proxy, '-X', 'POST', `${base}/mock`]), /real http/);

  // A host without rules is tunnelled untouched: the client sees the server's own certificate.
  assert.match(await curl([...proxy, `https://localhost:${secure.address().port}/`, '-k']), /real https/);

  // Adding a rule for that host restarts the proxy and starts intercepting it.
  await engine.setRules([{ ...rule, status: 418, pattern: `https://localhost:${secure.address().port}/` }]);
  assert.match(await curl([...proxy, `https://localhost:${secure.address().port}/`]), /418/);

  // Same URL, told apart by the request body (GraphQL style).
  const gql = `${base}/graphql`;
  await engine.setRules([{ ...rule, method: 'POST', status: 401, body: '{}', bodyMatchType: 'regex', bodyPattern: 'query Company\\b', pattern: gql }]);
  const post = (q) => curl([...proxy, '-H', 'content-type: application/json', '-d', JSON.stringify({ query: q }), gql]);
  assert.match(await post('query Company($id: ID!) { company }'), /401/);
  assert.match(await post('query currentUser { currentUser }'), /real http/);
  assert.match(await post('query CompanyList { list }'), /real http/);
  const options = await curl([...proxy, '-X', 'OPTIONS', '-H', 'access-control-request-method: POST', gql]);
  assert.match(options, /real http/);

  await new Promise((r) => setTimeout(r, 300));
  const log = [...seen.values()];
  assert.ok(log.some((e) => e.mocked && e.status === 503 && e.responseBody === '{"down":true}'));
});
