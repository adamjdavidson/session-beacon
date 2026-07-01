import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRegistryClient } from '../src/registry-client.js';

function memFs(initial = {}) {
  const files = { ...initial };
  return {
    files,
    existsSync: (p) => p in files,
    readFileSync: (p) => files[p] ?? '',
    appendFileSync: (p, s) => { files[p] = (files[p] ?? '') + s; },
    writeFileSync: (p, s) => { files[p] = s; },
  };
}

test('postSession sends a POST with bearer auth', async () => {
  const calls = [];
  const fetchImpl = async (url, opts) => { calls.push({ url, opts }); return { ok: true, status: 201 }; };
  const client = createRegistryClient({ baseUrl: 'https://w', token: 'tok', queuePath: '/q', fetchImpl, fs: memFs() });
  await client.postSession({ id: 's1', slug: 'todo-app' });
  assert.equal(calls[0].url, 'https://w/session');
  assert.equal(calls[0].opts.method, 'POST');
  assert.equal(calls[0].opts.headers.Authorization, 'Bearer tok');
});

test('postSession queues to disk when fetch fails', async () => {
  const fs = memFs();
  const fetchImpl = async () => { throw new Error('offline'); };
  const client = createRegistryClient({ baseUrl: 'https://w', token: 'tok', queuePath: '/q', fetchImpl, fs });
  await client.postSession({ id: 's1', slug: 'todo-app' });
  assert.ok(fs.files['/q'].includes('"/session"'));
});

test('flushQueue replays queued requests then clears the file on success', async () => {
  const line = JSON.stringify({ method: 'POST', path: '/session', body: { id: 's1' } }) + '\n';
  const fs = memFs({ '/q': line });
  const sent = [];
  const fetchImpl = async (url, opts) => { sent.push(url); return { ok: true, status: 201 }; };
  const client = createRegistryClient({ baseUrl: 'https://w', token: 'tok', queuePath: '/q', fetchImpl, fs });
  await client.flushQueue();
  assert.equal(sent[0], 'https://w/session');
  assert.equal(fs.files['/q'], '');
});

test('getWhere returns empty sessions on failure', async () => {
  const fetchImpl = async () => { throw new Error('offline'); };
  const client = createRegistryClient({ baseUrl: 'https://w', token: 'tok', queuePath: '/q', fetchImpl, fs: memFs() });
  const res = await client.getWhere('todo-app');
  assert.deepEqual(res, { sessions: [] });
});

test('flushQueue drops a line when replay returns HTTP 404', async () => {
  const line = JSON.stringify({ method: 'PATCH', path: '/session', body: { id: 's1' } }) + '\n';
  const fs = memFs({ '/q': line });
  let attempts = 0;
  const fetchImpl = async () => { attempts++; return { ok: false, status: 404 }; };
  const client = createRegistryClient({ baseUrl: 'https://w', token: 'tok', queuePath: '/q', fetchImpl, fs });
  await client.flushQueue();
  assert.equal(fs.files['/q'], '');
  assert.equal(attempts, 1);
});

test('flushQueue re-queues a line when replay returns HTTP 503', async () => {
  const line = JSON.stringify({ method: 'PATCH', path: '/session', body: { id: 's1' } }) + '\n';
  const fs = memFs({ '/q': line });
  const fetchImpl = async () => ({ ok: false, status: 503 });
  const client = createRegistryClient({ baseUrl: 'https://w', token: 'tok', queuePath: '/q', fetchImpl, fs });
  await client.flushQueue();
  assert.equal(fs.files['/q'], line);
});

test('flushQueue re-queues a line when replay returns HTTP 429', async () => {
  const line = JSON.stringify({ method: 'PATCH', path: '/session', body: { id: 's1' } }) + '\n';
  const fs = memFs({ '/q': line });
  const fetchImpl = async () => ({ ok: false, status: 429 });
  const client = createRegistryClient({ baseUrl: 'https://w', token: 'tok', queuePath: '/q', fetchImpl, fs });
  await client.flushQueue();
  assert.equal(fs.files['/q'], line);
});

test('flushQueue drops a corrupt line but still replays a valid line after it', async () => {
  const validLine = JSON.stringify({ method: 'POST', path: '/session', body: { id: 's1' } }) + '\n';
  const fs = memFs({ '/q': 'not json at all\n' + validLine });
  const sent = [];
  const fetchImpl = async (url) => { sent.push(url); return { ok: true, status: 201 }; };
  const client = createRegistryClient({ baseUrl: 'https://w', token: 'tok', queuePath: '/q', fetchImpl, fs });
  await client.flushQueue();
  assert.deepEqual(sent, ['https://w/session']);
  assert.equal(fs.files['/q'], '');
});

test('enqueue is guarded: appendFileSync throwing does not propagate out of postSession', async () => {
  const fs = memFs();
  fs.appendFileSync = () => { throw new Error('ENOSPC'); };
  const fetchImpl = async () => { throw new Error('offline'); };
  const client = createRegistryClient({ baseUrl: 'https://w', token: 'tok', queuePath: '/q', fetchImpl, fs });
  await assert.doesNotReject(client.postSession({ id: 's1', slug: 'todo-app' }));
});

test('flushQueue is guarded: fs read/write errors do not propagate (never-block)', async () => {
  const line = JSON.stringify({ method: 'POST', path: '/session', body: { id: 's1' } }) + '\n';
  const fs = memFs({ '/q': line });
  fs.readFileSync = () => { throw new Error('EACCES'); };
  const fetchImpl = async () => ({ ok: true, status: 201 });
  const client = createRegistryClient({ baseUrl: 'https://w', token: 'tok', queuePath: '/q', fetchImpl, fs });
  await assert.doesNotReject(client.flushQueue());
});
