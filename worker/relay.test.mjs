import assert from 'node:assert/strict';
import relay from './relay.mjs';

const APP = 'https://mrace1115.github.io', KEY = 'test-key-123';
let calls = [], reply = () => new Response('{"ok":1}');
globalThis.fetch = async (url, init) => { calls.push({ url: new URL(url), auth: init.headers.Authorization }); return reply(); };
async function ask(path, body, { origin = APP, method = 'POST', allowed = true } = {}) {
  calls = [];
  const res = await relay.fetch(new Request(`https://relay.test${path}`, { method, headers: origin ? { Origin: origin } : {},
    body: method === 'POST' ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined }),
    { KAKAO_REST_KEY: KEY, LIMIT: { limit: async () => ({ success: allowed }) } });
  return { status: res.status, cors: res.headers.get('Access-Control-Allow-Origin'), text: await res.text() };
}

// Place search: trimmed query, key added here, Kakao's answer passed through with CORS for the app
let r = await ask('/places', { query: ' 서울역 ' });
assert.deepEqual([r.status, r.cors, r.text], [200, APP, '{"ok":1}']);
assert.deepEqual([calls[0].url.host, calls[0].url.searchParams.get('query'), calls[0].auth], ['dapi.kakao.com', '서울역', `KakaoAK ${KEY}`]);

// Route: longitude first; a departure time switches to the expected-traffic endpoint
const from = [126.9706, 37.5559], to = [127.0276, 37.4979];
await ask('/route', { from, to });
assert.equal(calls[0].url.pathname, '/v1/directions');
assert.deepEqual(Object.fromEntries(calls[0].url.searchParams), { origin: '126.9706,37.5559', destination: '127.0276,37.4979' });
await ask('/route', { from, to, depart: '202612240800' });
assert.deepEqual([calls[0].url.pathname, calls[0].url.searchParams.get('departure_time')], ['/v1/future/directions', '202612240800']);

// Refused before Kakao is called
const refused = async (status, ...args) => {
  const x = await ask(...args);
  assert.deepEqual([x.status, calls.length], [status, 0], JSON.stringify(args));
  return x;
};
assert.equal((await refused(403, '/places', { query: 'a' }, { origin: 'https://evil.example' })).cors, null);
await refused(403, '/places', { query: 'a' }, { origin: null });
await refused(405, '/places', null, { method: 'GET' });
await refused(429, '/places', { query: 'a' }, { allowed: false });
for (const body of ['not json', 'null', {}, { query: '  ' }, { query: 5 }, { query: 'x'.repeat(101) }]) await refused(400, '/places', body);
for (const body of [{ from }, { from, to: [37.4979, 127.0276] }, { from: ['126.9&x=1', 37.5], to }, { from, to: [127, 37.4, 1] },
  { from, to, depart: '2026-12-24T08:00' }, { from, to, depart: '' }]) await refused(400, '/route', body);
await refused(400, '/other', { query: 'a' });

// Kakao's error text can quote the key: only the status reaches the caller
reply = () => new Response(`wrong appKey(${KEY}) format`, { status: 401 });
r = await ask('/places', { query: '서울역' });
assert.deepEqual([r.status, r.cors, r.text], [502, APP, '{"error":"kakao 401"}']);
reply = () => { throw new TypeError('fetch failed'); };
assert.equal((await ask('/places', { query: '서울역' })).text, '{"error":"kakao unreachable"}');
console.log('relay tests passed');
