import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleRequest } from '../worker/handler.js';

function makeKV() {
  const store = new Map();
  return {
    store,
    async put(key, value, opts) { store.set(key, { value, opts: opts || {} }); },
    async get(key) { return store.has(key) ? store.get(key).value : null; },
    async delete(key) { store.delete(key); },
    async list({ prefix }) {
      const keys = [...store.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name }));
      return { keys };
    },
  };
}

const TOKEN = 'test-token';
function env() { return { SESSIONS: makeKV(), BEACON_TOKEN: TOKEN }; }
function auth(extra = {}) { return { Authorization: `Bearer ${TOKEN}`, ...extra }; }

function sessionBody(over = {}) {
  return JSON.stringify({
    id: 's1', projectKey: 'github.com/me/todo-app', projectName: 'todo-app', slug: 'todo-app',
    color: '#3498db', tool: 'claude-code', environment: 'local', host: 'mac', tab: 't1',
    note: '', firstPrompt: '', startedAt: '2026-07-01T00:00:00.000Z',
    lastSeen: '2026-07-01T00:00:00.000Z', status: 'active', ...over,
  });
}

test('POST /session rejects missing auth with 401', async () => {
  const res = await handleRequest(new Request('https://x/session', { method: 'POST', body: sessionBody() }), env());
  assert.equal(res.status, 401);
});

test('POST /session stores the record with heartbeat TTL', async () => {
  const e = env();
  const res = await handleRequest(
    new Request('https://x/session', { method: 'POST', headers: auth(), body: sessionBody() }), e);
  assert.equal(res.status, 201);
  const entry = e.SESSIONS.store.get('session:todo-app:s1');
  assert.ok(entry, 'record stored under session:todo-app:s1');
  assert.equal(entry.opts.expirationTtl, 43200);
  assert.equal(JSON.parse(entry.value).color, '#3498db');
});

test('GET /list returns all live sessions', async () => {
  const e = env();
  await handleRequest(new Request('https://x/session', { method: 'POST', headers: auth(), body: sessionBody() }), e);
  await handleRequest(new Request('https://x/session', { method: 'POST', headers: auth(),
    body: sessionBody({ id: 's2', slug: 'research', projectName: 'research' }) }), e);
  const res = await handleRequest(new Request('https://x/list', { headers: auth() }), e);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.sessions.length, 2);
});

function patchBody(over = {}) {
  return JSON.stringify({ slug: 'todo-app', id: 's1', patch: {}, ...over });
}

test('PATCH /session merges note and keeps heartbeat TTL', async () => {
  const e = env();
  await handleRequest(new Request('https://x/session', { method: 'POST', headers: auth(), body: sessionBody() }), e);
  const res = await handleRequest(new Request('https://x/session', { method: 'PATCH', headers: auth(),
    body: patchBody({ patch: { note: 'add auth', lastSeen: '2026-07-01T01:00:00.000Z' } }) }), e);
  assert.equal(res.status, 200);
  const entry = e.SESSIONS.store.get('session:todo-app:s1');
  assert.equal(JSON.parse(entry.value).note, 'add auth');
  assert.equal(JSON.parse(entry.value).lastSeen, '2026-07-01T01:00:00.000Z');
  assert.equal(entry.opts.expirationTtl, 43200);
});

test('PATCH /session with status closed uses 30-min TTL', async () => {
  const e = env();
  await handleRequest(new Request('https://x/session', { method: 'POST', headers: auth(), body: sessionBody() }), e);
  const res = await handleRequest(new Request('https://x/session', { method: 'PATCH', headers: auth(),
    body: patchBody({ status: 'closed' }) }), e);
  assert.equal(res.status, 200);
  const entry = e.SESSIONS.store.get('session:todo-app:s1');
  assert.equal(JSON.parse(entry.value).status, 'closed');
  assert.equal(entry.opts.expirationTtl, 1800);
});

test('PATCH /session on missing record returns 404', async () => {
  const res = await handleRequest(new Request('https://x/session', { method: 'PATCH', headers: auth(),
    body: patchBody({ id: 'nope' }) }), env());
  assert.equal(res.status, 404);
});

test('GET /list rejects Authorization: Bearer undefined when BEACON_TOKEN is unset', async () => {
  const e = { SESSIONS: makeKV(), BEACON_TOKEN: undefined };
  const res = await handleRequest(
    new Request('https://x/list', { headers: { Authorization: 'Bearer undefined' } }), e);
  assert.equal(res.status, 401);
});

test('GET /where returns only the matching project, newest first', async () => {
  const e = env();
  await handleRequest(new Request('https://x/session', { method: 'POST', headers: auth(),
    body: sessionBody({ id: 's1', lastSeen: '2026-07-01T00:00:00.000Z' }) }), e);
  await handleRequest(new Request('https://x/session', { method: 'POST', headers: auth(),
    body: sessionBody({ id: 's2', lastSeen: '2026-07-01T05:00:00.000Z' }) }), e);
  await handleRequest(new Request('https://x/session', { method: 'POST', headers: auth(),
    body: sessionBody({ id: 's3', slug: 'research', projectName: 'research' }) }), e);

  const res = await handleRequest(new Request('https://x/where?project=Todo%20App', { headers: auth() }), e);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.sessions.length, 2);
  assert.deepEqual(body.sessions.map((s) => s.id), ['s2', 's1']); // newest lastSeen first
});
