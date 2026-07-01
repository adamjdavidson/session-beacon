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

test('prompt repaints title and heartbeats only (no note write)', async () => {
  const { tty, client, deps } = baseDeps();
  await runBeacon({ cmd: 'prompt', tool: 'claude-code', text: 'add auth flow', deps });
  const patch = client.calls.patched[0];
  assert.deepEqual(patch, { slug: 'todo-app', id: 's1', patch: { lastSeen: '2026-07-01T00:00:00.000Z' } });
  assert.ok(tty.join('').includes('todo-app · "add auth flow"'));
});

test('tag writes the generated label as the note and refines the title', async () => {
  const { tty, client, deps } = baseDeps();
  deps.tagger = async () => 'Adding an auth flow';
  await runBeacon({ cmd: 'tag', tool: 'claude-code', text: 'please add a login/auth flow', deps });
  const patch = client.calls.patched[0];
  assert.equal(patch.patch.note, 'Adding an auth flow');
  assert.ok(tty.join('').includes('todo-app · Adding an auth flow'));
});

test('tag falls back to the truncated prompt when the tagger returns null', async () => {
  const { client, deps } = baseDeps();
  deps.tagger = async () => null;
  await runBeacon({ cmd: 'tag', tool: 'claude-code', text: 'please add a login/auth flow', deps });
  assert.equal(client.calls.patched[0].patch.note, 'please add a login/auth flow');
});

test('tag is a no-op for trivial prompts', async () => {
  const { client, deps } = baseDeps();
  deps.tagger = async () => 'should not run';
  await runBeacon({ cmd: 'tag', tool: 'claude-code', text: 'yes', deps });
  assert.equal(client.calls.patched.length, 0);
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

test('beat also flushes the offline queue first', async () => {
  const { client, deps } = baseDeps();
  await runBeacon({ cmd: 'beat', tool: 'claude-code', deps });
  assert.equal(client.calls.flush, 1);
});
