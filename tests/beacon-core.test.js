import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runBeacon } from '../src/beacon-core.js';

function stubClient() {
  const calls = { flush: 0, posted: [], patched: [] };
  return {
    calls,
    flushQueue: async () => { calls.flush++; },
    postSession: async (r) => { calls.posted.push(r); },
    patchSession: async (b) => { calls.patched.push(b); },
    getWhere: async () => ({ sessions: [] }),
  };
}

function baseDeps(over = {}) {
  const tty = [];
  const client = stubClient();
  return {
    tty, client,
    deps: {
      hook: { session_id: 's1', cwd: '/home/x/wt', tab: 't1' },
      gitRemote: 'git@github.com:me/todo-app.git',
      hostname: 'Adams-MacBook.local',
      envOverride: '',
      now: '2026-07-01T00:00:00.000Z',
      client,
      writeTty: (s) => tty.push(s),
      ...over,
    },
  };
}

test('start posts a record and paints title + color', async () => {
  const { tty, client, deps } = baseDeps();
  await runBeacon({ cmd: 'start', tool: 'claude-code', deps });
  assert.equal(client.calls.flush, 1);
  const rec = client.calls.posted[0];
  assert.equal(rec.id, 's1');
  assert.equal(rec.projectName, 'todo-app');
  assert.equal(rec.slug, 'todo-app');
  assert.equal(rec.environment, 'local');
  assert.equal(rec.tool, 'claude-code');
  assert.equal(rec.status, 'active');
  // painted the deterministic color and the project title
  assert.ok(tty.join('').includes(rec.color));
  assert.ok(tty.join('').includes('\x1b]2;todo-app\x07'));
});

test('prompt sets note and repaints title with the text', async () => {
  const { tty, client, deps } = baseDeps();
  await runBeacon({ cmd: 'prompt', tool: 'claude-code', text: 'add auth flow', deps });
  const patch = client.calls.patched[0];
  assert.equal(patch.slug, 'todo-app');
  assert.equal(patch.id, 's1');
  assert.equal(patch.patch.note, 'add auth flow');
  assert.ok(tty.join('').includes('todo-app · "add auth flow"'));
});

test('end closes the session and paints red', async () => {
  const { tty, client, deps } = baseDeps();
  await runBeacon({ cmd: 'end', tool: 'claude-code', deps });
  const patch = client.calls.patched[0];
  assert.equal(patch.status, 'closed');
  assert.ok(tty.join('').includes('#c0392b'));
});

test('beat only refreshes lastSeen', async () => {
  const { client, deps } = baseDeps();
  await runBeacon({ cmd: 'beat', tool: 'claude-code', deps });
  assert.deepEqual(client.calls.patched[0], { slug: 'todo-app', id: 's1', patch: { lastSeen: '2026-07-01T00:00:00.000Z' } });
});
