# Session Beacon Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Auto color-code supacode terminal tabs per project and maintain a live, queryable registry of which terminal currently holds which project across local and exe.dev VM sessions (Claude Code + Pi).

**Architecture:** Two independent layers. (1) A local **visual layer**: a Node CLI (`beacon`) computes a deterministic per-project color and writes `OSC` escape sequences to `/dev/tty` to set tab title + background — instant, no network, no restart. (2) A **registry layer**: a Cloudflare Worker over KV that live sessions report to via HTTPS; queried with a `where` CLI. Agent hooks (SessionStart / UserPromptSubmit / PostToolUse / SessionEnd) invoke `beacon` subcommands.

**Tech Stack:** Node.js (ESM, no runtime deps), `node:test` for tests, Cloudflare Workers + KV, Wrangler for deploy.

## Global Constraints

- Node.js ESM only (`"type": "module"` in `package.json`); **no runtime dependencies**; tests use the built-in `node:test` + `node:assert/strict` (run with `node --test`).
- **Writing to `/dev/tty` must never throw** — swallow all errors (non-interactive contexts have no tty).
- **The registry must never block a session** — network failures are caught; failed writes are queued to a local JSONL file and flushed on the next `beacon` run.
- **Red is reserved for ended sessions** (`ENDED_RED = "#c0392b"`) and is excluded from the per-project palette.
- TTLs: active/heartbeat KV entries expire after **43200s (12h)**; closed entries after **1800s (30min)**.
- Escape sequences: title = `\x1b]2;<title>\x07` (`OSC 2`); background = `\x1b]11;<hex>\x07` (`OSC 11`).
- Registry auth: every Worker request requires header `Authorization: Bearer <BEACON_TOKEN>`; missing/wrong → `401`.
- KV key format: `session:<slug>:<id>` where `slug` is the slugified project name.

---

### Task 1: Supacode-override spike (MANUAL, run on the Mac)

This is a manual de-risking test, not code. It answers: do our `OSC 2`/`OSC 11` sequences survive supacode's own per-worktree tab management, locally and over SSH from a VM? Its result decides whether we need the "re-emit on every prompt" mitigation (already built into `beacon prompt`, so the build proceeds regardless — this just records reality).

**Files:**
- Create: `docs/superpowers/SPIKE-RESULTS.md`

- [ ] **Step 1: Test locally in a supacode tab.** Open a supacode tab on a local git worktree. Run:

```bash
printf '\033]2;SPIKE-LOCAL\007'       # should rename the tab
printf '\033]11;#8e44ad\007'          # should turn the background purple
```

Observe: did the tab title change to `SPIKE-LOCAL`? Did the background turn purple? Did it persist, or did supacode overwrite it within a few seconds?

- [ ] **Step 2: Test over SSH from a VM.** In a supacode tab, SSH into an exe.dev VM, then run the same two `printf` commands inside the VM. Observe the same two questions (title change, color change, persistence).

- [ ] **Step 3: Test the mitigation.** In whichever context supacode overwrote the values, re-run the two `printf` lines and confirm re-emitting restores title+color (this validates the `beacon prompt` re-emit strategy).

- [ ] **Step 4: Record results.** Write `docs/superpowers/SPIKE-RESULTS.md` with a filled table:

```markdown
# Supacode Override Spike — Results (YYYY-MM-DD)

| Context | Title set? | Color set? | Persisted? | Re-emit restores? |
|---|---|---|---|---|
| Local supacode tab | yes/no | yes/no | yes/no | yes/no |
| Over SSH from VM   | yes/no | yes/no | yes/no | yes/no |

**Decision:** [OSC works as-is] OR [supacode overrides — rely on re-emit on each prompt/tool-use] OR [OSC blocked — escalate: investigate supacode config/libghostty passthrough].
```

- [ ] **Step 5: Commit**

```bash
git add docs/superpowers/SPIKE-RESULTS.md
git commit -m "docs: record supacode OSC override spike results"
```

---

### Task 2: Project scaffold + OSC formatting

**Files:**
- Create: `package.json`
- Create: `src/osc.js`
- Test: `tests/osc.test.js`

**Interfaces:**
- Produces:
  - `oscTitle(title: string): string` → `\x1b]2;<title>\x07`
  - `oscBackground(hex: string): string` → `\x1b]11;<hex>\x07`
  - `writeTty(seq: string): void` → writes `seq` to `/dev/tty`; never throws.

- [ ] **Step 1: Create `package.json`**

```json
{
  "name": "session-beacon",
  "version": "0.1.0",
  "type": "module",
  "private": true,
  "bin": {
    "beacon": "src/beacon.js",
    "where": "src/where.js"
  },
  "scripts": {
    "test": "node --test"
  }
}
```

- [ ] **Step 2: Write the failing test** — `tests/osc.test.js`

```javascript
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { oscTitle, oscBackground, writeTty } from '../src/osc.js';

test('oscTitle wraps title in OSC 2 sequence', () => {
  assert.equal(oscTitle('todo-app'), '\x1b]2;todo-app\x07');
});

test('oscBackground wraps hex in OSC 11 sequence', () => {
  assert.equal(oscBackground('#8e44ad'), '\x1b]11;#8e44ad\x07');
});

test('writeTty never throws when tty is unavailable', () => {
  // Should be a no-op that swallows errors, not throw.
  assert.doesNotThrow(() => writeTty('\x1b]2;x\x07'));
});
```

- [ ] **Step 3: Run test to verify it fails**

Run: `node --test tests/osc.test.js`
Expected: FAIL — `Cannot find module '../src/osc.js'`.

- [ ] **Step 4: Write minimal implementation** — `src/osc.js`

```javascript
import { writeFileSync } from 'node:fs';

export function oscTitle(title) {
  return `\x1b]2;${title}\x07`;
}

export function oscBackground(hex) {
  return `\x1b]11;${hex}\x07`;
}

export function writeTty(seq) {
  try {
    writeFileSync('/dev/tty', seq);
  } catch {
    // No controlling terminal (non-interactive) — silently skip.
  }
}
```

- [ ] **Step 5: Run test to verify it passes**

Run: `node --test tests/osc.test.js`
Expected: PASS (3 tests).

- [ ] **Step 6: Commit**

```bash
git add package.json src/osc.js tests/osc.test.js
git commit -m "feat: OSC title/background formatting + safe tty writer"
```

---

### Task 3: Project identity

**Files:**
- Create: `src/identity.js`
- Test: `tests/identity.test.js`

**Interfaces:**
- Produces:
  - `normalizeRemote(url: string): string` — strips protocol/user/`.git` → `host/path` (e.g. `github.com/me/todo-app`).
  - `deriveProjectKey({ cwd: string, gitRemote?: string }): string` — normalized remote if present, else `basename(cwd)`.
  - `projectName(projectKey: string): string` — last `/`-segment of the key.
  - `slug(name: string): string` — lowercased, non-alphanumerics collapsed to single `-`, trimmed.

- [ ] **Step 1: Write the failing test** — `tests/identity.test.js`

```javascript
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeRemote, deriveProjectKey, projectName, slug } from '../src/identity.js';

test('normalizeRemote handles ssh form', () => {
  assert.equal(normalizeRemote('git@github.com:me/todo-app.git'), 'github.com/me/todo-app');
});

test('normalizeRemote handles https form', () => {
  assert.equal(normalizeRemote('https://github.com/me/todo-app.git'), 'github.com/me/todo-app');
});

test('deriveProjectKey prefers normalized remote', () => {
  assert.equal(
    deriveProjectKey({ cwd: '/home/x/wt-3', gitRemote: 'git@github.com:me/todo-app.git' }),
    'github.com/me/todo-app'
  );
});

test('deriveProjectKey falls back to cwd basename', () => {
  assert.equal(deriveProjectKey({ cwd: '/home/x/research-notes' }), 'research-notes');
});

test('projectName is the last path segment', () => {
  assert.equal(projectName('github.com/me/todo-app'), 'todo-app');
});

test('slug lowercases and collapses non-alphanumerics', () => {
  assert.equal(slug('Todo App!!'), 'todo-app');
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/identity.test.js`
Expected: FAIL — module not found.

- [ ] **Step 3: Write minimal implementation** — `src/identity.js`

```javascript
export function normalizeRemote(url) {
  let s = url.trim();
  s = s.replace(/^\w+:\/\//, '');        // strip protocol
  s = s.replace(/^[^@]+@/, '');           // strip user@
  s = s.replace(/:/, '/');                // ssh host:path -> host/path
  s = s.replace(/\.git$/, '');            // strip trailing .git
  s = s.replace(/\/+$/, '');              // strip trailing slashes
  return s;
}

function basename(p) {
  const parts = p.replace(/\/+$/, '').split('/');
  return parts[parts.length - 1];
}

export function deriveProjectKey({ cwd, gitRemote }) {
  if (gitRemote && gitRemote.trim()) return normalizeRemote(gitRemote);
  return basename(cwd);
}

export function projectName(projectKey) {
  return basename(projectKey);
}

export function slug(name) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/identity.test.js`
Expected: PASS (6 tests).

- [ ] **Step 5: Commit**

```bash
git add src/identity.js tests/identity.test.js
git commit -m "feat: project identity derivation (remote/cwd -> key, name, slug)"
```

---

### Task 4: Deterministic per-project color

**Files:**
- Create: `src/color.js`
- Test: `tests/color.test.js`

**Interfaces:**
- Produces:
  - `PALETTE: string[]` — 14 distinct terminal-friendly hex colors, no red.
  - `ENDED_RED: string` — `"#c0392b"`.
  - `colorForProject(projectKey: string): string` — deterministic FNV-1a hash → `PALETTE` entry.

- [ ] **Step 1: Write the failing test** — `tests/color.test.js`

```javascript
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PALETTE, ENDED_RED, colorForProject } from '../src/color.js';

test('ENDED_RED is the reserved red and not in the palette', () => {
  assert.equal(ENDED_RED, '#c0392b');
  assert.ok(!PALETTE.includes(ENDED_RED));
});

test('colorForProject is deterministic', () => {
  assert.equal(colorForProject('github.com/me/todo-app'), colorForProject('github.com/me/todo-app'));
});

test('colorForProject returns a palette color', () => {
  assert.ok(PALETTE.includes(colorForProject('github.com/me/todo-app')));
});

test('different projects can get different colors', () => {
  const a = colorForProject('github.com/me/todo-app');
  const b = colorForProject('github.com/me/research');
  // Not guaranteed distinct in general, but these two specific keys must differ
  // to catch a hash that ignores its input.
  assert.notEqual(a, b);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/color.test.js`
Expected: FAIL — module not found.

- [ ] **Step 3: Write minimal implementation** — `src/color.js`

```javascript
export const PALETTE = [
  '#1abc9c', '#2ecc71', '#3498db', '#9b59b6', '#f1c40f', '#e67e22', '#16a085',
  '#27ae60', '#2980b9', '#8e44ad', '#f39c12', '#d35400', '#7f8c8d', '#2c3e50',
];

export const ENDED_RED = '#c0392b';

function fnv1a(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export function colorForProject(projectKey) {
  return PALETTE[fnv1a(projectKey) % PALETTE.length];
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/color.test.js`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add src/color.js tests/color.test.js
git commit -m "feat: deterministic per-project color (FNV-1a -> palette), reserved red"
```

---

### Task 5: Environment detection

**Files:**
- Create: `src/environment.js`
- Test: `tests/environment.test.js`

**Interfaces:**
- Produces:
  - `detectEnvironment({ hostname: string, override?: string }): string` — returns `override` if set; else `"local"` when `hostname` ends with `.local`; else `vm:<short-hostname>`.

- [ ] **Step 1: Write the failing test** — `tests/environment.test.js`

```javascript
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectEnvironment } from '../src/environment.js';

test('explicit override wins', () => {
  assert.equal(detectEnvironment({ hostname: 'anything', override: 'vm:todo-builder' }), 'vm:todo-builder');
});

test('.local hostname is treated as local', () => {
  assert.equal(detectEnvironment({ hostname: 'Adams-MacBook.local' }), 'local');
});

test('other hostnames become vm:<short-hostname>', () => {
  assert.equal(detectEnvironment({ hostname: 'exe-vm-1234.internal' }), 'vm:exe-vm-1234');
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/environment.test.js`
Expected: FAIL — module not found.

- [ ] **Step 3: Write minimal implementation** — `src/environment.js`

```javascript
export function detectEnvironment({ hostname, override }) {
  if (override && override.trim()) return override.trim();
  if (hostname.endsWith('.local')) return 'local';
  const short = hostname.split('.')[0];
  return `vm:${short}`;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/environment.test.js`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add src/environment.js tests/environment.test.js
git commit -m "feat: environment detection (override / local / vm:<host>)"
```

---

### Task 6: Worker handler — POST /session + GET /list

**Files:**
- Create: `worker/handler.js`
- Test: `tests/worker-handler.test.js`

**Interfaces:**
- Consumes: `env` object with `env.SESSIONS` (KV-like: `put(key, value, opts?)`, `get(key)`, `list({prefix})`, `delete(key)`) and `env.BEACON_TOKEN` (string).
- Produces:
  - `handleRequest(request: Request, env): Promise<Response>`
  - Constants `HEARTBEAT_TTL_S = 43200`, `CLOSED_TTL_S = 1800`.
  - Test helper (in test file only): `makeKV()` — Map-backed stub.
- Record shape stored as JSON string under key `session:<slug>:<id>`:
  `{ id, projectKey, projectName, slug, color, tool, environment, host, tab, note, firstPrompt, startedAt, lastSeen, status }`.

- [ ] **Step 1: Write the failing test** — `tests/worker-handler.test.js`

```javascript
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/worker-handler.test.js`
Expected: FAIL — module not found.

- [ ] **Step 3: Write minimal implementation** — `worker/handler.js`

```javascript
export const HEARTBEAT_TTL_S = 43200; // 12h
export const CLOSED_TTL_S = 1800;     // 30min

function unauthorized(request, env) {
  return request.headers.get('Authorization') !== `Bearer ${env.BEACON_TOKEN}`;
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

async function readAll(env) {
  const { keys } = await env.SESSIONS.list({ prefix: 'session:' });
  const out = [];
  for (const { name } of keys) {
    const v = await env.SESSIONS.get(name);
    if (v) out.push(JSON.parse(v));
  }
  return out;
}

export async function handleRequest(request, env) {
  if (unauthorized(request, env)) return json({ error: 'unauthorized' }, 401);
  const url = new URL(request.url);
  const method = request.method;

  if (method === 'POST' && url.pathname === '/session') {
    const rec = await request.json();
    await env.SESSIONS.put(`session:${rec.slug}:${rec.id}`, JSON.stringify(rec), { expirationTtl: HEARTBEAT_TTL_S });
    return json({ ok: true }, 201);
  }

  if (method === 'GET' && url.pathname === '/list') {
    return json({ sessions: await readAll(env) });
  }

  return json({ error: 'not found' }, 404);
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/worker-handler.test.js`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add worker/handler.js tests/worker-handler.test.js
git commit -m "feat: worker POST /session + GET /list with bearer auth"
```

---

### Task 7: Worker handler — PATCH /session (note, heartbeat, close)

**Files:**
- Modify: `worker/handler.js`
- Test: `tests/worker-handler.test.js` (append)

**Interfaces:**
- Consumes: existing `handleRequest`, `HEARTBEAT_TTL_S`, `CLOSED_TTL_S`, `makeKV` test helper.
- Produces: `PATCH /session` — body `{ slug, id, patch: {...}, status?: 'active'|'closed' }`. Merges `patch` into the stored record, sets `lastSeen` from `patch.lastSeen` if present, re-puts with TTL = `CLOSED_TTL_S` when `status === 'closed'` else `HEARTBEAT_TTL_S`. Returns `404` if the record is absent.

- [ ] **Step 1: Write the failing test** — append to `tests/worker-handler.test.js`

```javascript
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/worker-handler.test.js`
Expected: FAIL — PATCH returns 404/not-found for the merge cases (branch not implemented).

- [ ] **Step 3: Write minimal implementation** — insert before the final `return json({ error: 'not found' }, 404);` in `worker/handler.js`

```javascript
  if (method === 'PATCH' && url.pathname === '/session') {
    const { slug, id, patch = {}, status } = await request.json();
    const key = `session:${slug}:${id}`;
    const existing = await env.SESSIONS.get(key);
    if (!existing) return json({ error: 'not found' }, 404);
    const rec = { ...JSON.parse(existing), ...patch };
    if (status) rec.status = status;
    const ttl = rec.status === 'closed' ? CLOSED_TTL_S : HEARTBEAT_TTL_S;
    await env.SESSIONS.put(key, JSON.stringify(rec), { expirationTtl: ttl });
    return json({ ok: true });
  }
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/worker-handler.test.js`
Expected: PASS (6 tests total).

- [ ] **Step 5: Commit**

```bash
git add worker/handler.js tests/worker-handler.test.js
git commit -m "feat: worker PATCH /session (merge note, heartbeat TTL, 30-min close)"
```

---

### Task 8: Worker handler — GET /where?project=

**Files:**
- Modify: `worker/handler.js`
- Test: `tests/worker-handler.test.js` (append)

**Interfaces:**
- Consumes: existing handler + helpers.
- Produces: `GET /where?project=<name>` — slugifies `project`, lists prefix `session:<slug>:`, returns `{ sessions: [...] }` sorted by `lastSeen` descending. Uses an inlined slugify identical to `src/identity.js`'s `slug`.

- [ ] **Step 1: Write the failing test** — append to `tests/worker-handler.test.js`

```javascript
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/worker-handler.test.js`
Expected: FAIL — `/where` returns 404.

- [ ] **Step 3: Write minimal implementation** — add to `worker/handler.js`

Add this helper near the top (after the TTL constants):

```javascript
function slugify(name) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}
```

Insert this branch before the final 404 return:

```javascript
  if (method === 'GET' && url.pathname === '/where') {
    const project = url.searchParams.get('project') || '';
    const prefix = `session:${slugify(project)}:`;
    const { keys } = await env.SESSIONS.list({ prefix });
    const sessions = [];
    for (const { name } of keys) {
      const v = await env.SESSIONS.get(name);
      if (v) sessions.push(JSON.parse(v));
    }
    sessions.sort((a, b) => (a.lastSeen < b.lastSeen ? 1 : -1));
    return json({ sessions });
  }
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/worker-handler.test.js`
Expected: PASS (7 tests total).

- [ ] **Step 5: Commit**

```bash
git add worker/handler.js tests/worker-handler.test.js
git commit -m "feat: worker GET /where?project= (prefix list, newest-first)"
```

---

### Task 9: Worker deploy wiring (Wrangler) — includes MANUAL deploy

**Files:**
- Create: `worker/index.js`
- Create: `worker/wrangler.toml`
- Create: `worker/.dev.vars.example`
- Create: `worker/README.md`

**Interfaces:**
- Consumes: `handleRequest` from `worker/handler.js`.
- Produces: a deployable Worker exporting `{ fetch }`; a KV binding named `SESSIONS`; a secret `BEACON_TOKEN`.

- [ ] **Step 1: Create the Worker entrypoint** — `worker/index.js`

```javascript
import { handleRequest } from './handler.js';

export default {
  fetch: (request, env) => handleRequest(request, env),
};
```

- [ ] **Step 2: Create `worker/wrangler.toml`** (leave `id` blank until Step 5 creates the namespace)

```toml
name = "session-beacon"
main = "index.js"
compatibility_date = "2026-01-01"

[[kv_namespaces]]
binding = "SESSIONS"
id = "REPLACE_WITH_NAMESPACE_ID"
```

- [ ] **Step 3: Create `worker/.dev.vars.example`**

```
BEACON_TOKEN=choose-a-long-random-string
```

- [ ] **Step 4: Create `worker/README.md`**

```markdown
# session-beacon Worker

Deploy:

    cd worker
    npx wrangler kv namespace create SESSIONS   # copy the printed id into wrangler.toml
    npx wrangler secret put BEACON_TOKEN        # paste the same token the beacon CLI uses
    npx wrangler deploy                          # prints the https://…workers.dev URL

Local smoke test:

    cp .dev.vars.example .dev.vars               # set BEACON_TOKEN
    npx wrangler dev                             # then curl the endpoints with the Bearer header
```

- [ ] **Step 5: MANUAL — deploy the Worker.** Run the commands from the README (requires a logged-in Cloudflare account: `npx wrangler login`). Record the resulting URL and token — they become `BEACON_URL` and `BEACON_TOKEN` for the CLI (Task 13). Verify with:

```bash
curl -s -H "Authorization: Bearer $BEACON_TOKEN" "$BEACON_URL/list"
```
Expected: `{"sessions":[]}`.

- [ ] **Step 6: Commit** (never commit `.dev.vars`)

```bash
git add worker/index.js worker/wrangler.toml worker/.dev.vars.example worker/README.md
git commit -m "feat: wrangler wiring for session-beacon worker"
```

---

### Task 10: Registry client (with offline queue)

**Files:**
- Create: `src/registry-client.js`
- Test: `tests/registry-client.test.js`

**Interfaces:**
- Consumes: nothing from prior tasks (self-contained).
- Produces:
  - `createRegistryClient({ baseUrl, token, queuePath, fetchImpl, fs }): { postSession, patchSession, getWhere, flushQueue }`
    - `postSession(record): Promise<void>` → `POST {baseUrl}/session`; on throw/non-ok, append `{ method:'POST', path:'/session', body:record }` to `queuePath`.
    - `patchSession(body): Promise<void>` → `PATCH {baseUrl}/session`; queue on failure.
    - `getWhere(project): Promise<{sessions: object[]}>` → `GET {baseUrl}/where?project=…`; returns `{sessions:[]}` on failure.
    - `flushQueue(): Promise<void>` → replays queued lines; drops them only on success.
  - `fs` is an injected object with `readFileSync`, `appendFileSync`, `writeFileSync`, `existsSync` (defaults to `node:fs` in the real CLI).

- [ ] **Step 1: Write the failing test** — `tests/registry-client.test.js`

```javascript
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/registry-client.test.js`
Expected: FAIL — module not found.

- [ ] **Step 3: Write minimal implementation** — `src/registry-client.js`

```javascript
export function createRegistryClient({ baseUrl, token, queuePath, fetchImpl, fs }) {
  const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };

  function enqueue(method, path, body) {
    fs.appendFileSync(queuePath, JSON.stringify({ method, path, body }) + '\n');
  }

  async function send(method, path, body) {
    const res = await fetchImpl(`${baseUrl}${path}`, { method, headers, body: JSON.stringify(body) });
    if (!res || !res.ok) throw new Error(`bad status ${res && res.status}`);
    return res;
  }

  async function postSession(record) {
    try { await send('POST', '/session', record); }
    catch { enqueue('POST', '/session', record); }
  }

  async function patchSession(body) {
    try { await send('PATCH', '/session', body); }
    catch { enqueue('PATCH', '/session', body); }
  }

  async function getWhere(project) {
    try {
      const res = await fetchImpl(`${baseUrl}/where?project=${encodeURIComponent(project)}`, { headers });
      if (!res || !res.ok) throw new Error('bad status');
      return await res.json();
    } catch {
      return { sessions: [] };
    }
  }

  async function flushQueue() {
    if (!fs.existsSync(queuePath)) return;
    const lines = fs.readFileSync(queuePath, 'utf8').split('\n').filter(Boolean);
    const remaining = [];
    for (const line of lines) {
      const { method, path, body } = JSON.parse(line);
      try { await send(method, path, body); }
      catch { remaining.push(line); }
    }
    fs.writeFileSync(queuePath, remaining.length ? remaining.join('\n') + '\n' : '');
  }

  return { postSession, patchSession, getWhere, flushQueue };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/registry-client.test.js`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add src/registry-client.js tests/registry-client.test.js
git commit -m "feat: registry client with offline queue + flush"
```

---

### Task 11: `beacon` core command runner

**Files:**
- Create: `src/beacon-core.js`
- Create: `src/beacon.js`
- Test: `tests/beacon-core.test.js`

**Interfaces:**
- Consumes: `deriveProjectKey`, `projectName`, `slug` (identity.js); `colorForProject`, `ENDED_RED` (color.js); `detectEnvironment` (environment.js); `oscTitle`, `oscBackground` (osc.js).
- Produces:
  - `runBeacon({ cmd, tool, text, deps }): Promise<void>` where `deps = { hook, gitRemote, hostname, envOverride, now, client, writeTty }`.
    - `hook` = `{ session_id, cwd, tab }` (parsed hook stdin; `tab` optional).
    - `cmd` ∈ `start | prompt | beat | end`.
    - `start`: build record, `writeTty(oscBackground(color) + oscTitle(name))`, `client.flushQueue()` then `client.postSession(record)`.
    - `prompt`: `writeTty(oscTitle(`${name} · "${truncate(text)}"`))`, `client.patchSession({ slug, id, patch: { note: text, firstPrompt: text, lastSeen: now } })`.
    - `beat`: `client.patchSession({ slug, id, patch: { lastSeen: now } })`.
    - `end`: `writeTty(oscBackground(ENDED_RED))`, `client.patchSession({ slug, id, patch: { lastSeen: now }, status: 'closed' })`.
  - `truncate(s)` → first 40 chars, single-line.
- `src/beacon.js` is the thin CLI: parses `argv`/env, reads stdin JSON, wires real deps, calls `runBeacon`.

- [ ] **Step 1: Write the failing test** — `tests/beacon-core.test.js`

```javascript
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/beacon-core.test.js`
Expected: FAIL — module not found.

- [ ] **Step 3: Write minimal implementation** — `src/beacon-core.js`

```javascript
import { deriveProjectKey, projectName, slug } from './identity.js';
import { colorForProject, ENDED_RED } from './color.js';
import { detectEnvironment } from './environment.js';
import { oscTitle, oscBackground } from './osc.js';

export function truncate(s) {
  return (s || '').replace(/\s+/g, ' ').trim().slice(0, 40);
}

export async function runBeacon({ cmd, tool, text, deps }) {
  const { hook, gitRemote, hostname, envOverride, now, client, writeTty } = deps;
  const projectKey = deriveProjectKey({ cwd: hook.cwd, gitRemote });
  const name = projectName(projectKey);
  const projSlug = slug(name);
  const color = colorForProject(projectKey);
  const id = hook.session_id;

  if (cmd === 'start') {
    const record = {
      id, projectKey, projectName: name, slug: projSlug, color, tool,
      environment: detectEnvironment({ hostname, override: envOverride }),
      host: hostname, tab: hook.tab || '', note: '', firstPrompt: '',
      startedAt: now, lastSeen: now, status: 'active',
    };
    writeTty(oscBackground(color) + oscTitle(name));
    await client.flushQueue();
    await client.postSession(record);
    return;
  }

  if (cmd === 'prompt') {
    writeTty(oscTitle(`${name} · "${truncate(text)}"`));
    await client.flushQueue();
    await client.patchSession({ slug: projSlug, id, patch: { note: text, firstPrompt: text, lastSeen: now } });
    return;
  }

  if (cmd === 'beat') {
    await client.patchSession({ slug: projSlug, id, patch: { lastSeen: now } });
    return;
  }

  if (cmd === 'end') {
    writeTty(oscBackground(ENDED_RED));
    await client.patchSession({ slug: projSlug, id, patch: { lastSeen: now }, status: 'closed' });
    return;
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/beacon-core.test.js`
Expected: PASS (4 tests).

- [ ] **Step 5: Write the thin CLI wrapper** — `src/beacon.js`

```javascript
#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { createRegistryClient } from './registry-client.js';
import { writeTty } from './osc.js';
import { runBeacon } from './beacon-core.js';

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function readStdin() {
  try { return JSON.parse(readFileSync(0, 'utf8') || '{}'); } catch { return {}; }
}

function gitRemote(cwd) {
  try { return execFileSync('git', ['-C', cwd, 'config', '--get', 'remote.origin.url'], { encoding: 'utf8' }).trim(); }
  catch { return ''; }
}

const cmd = process.argv[2];
const hook = readStdin();
const cwd = hook.cwd || process.cwd();
const client = createRegistryClient({
  baseUrl: process.env.BEACON_URL,
  token: process.env.BEACON_TOKEN,
  queuePath: join(homedir(), '.beacon-queue.jsonl'),
  fetchImpl: fetch,
  fs: await import('node:fs'),
});

await runBeacon({
  cmd,
  tool: arg('tool') || 'claude-code',
  text: arg('text') || hook.prompt || '',
  deps: {
    hook: { session_id: hook.session_id || `${hostname()}-${cwd}`, cwd, tab: hook.tab },
    gitRemote: gitRemote(cwd),
    hostname: hostname(),
    envOverride: process.env.BEACON_ENV || '',
    now: new Date().toISOString(),
    client,
    writeTty,
  },
});
```

- [ ] **Step 6: Smoke-test the CLI wiring** (no network needed; queues offline)

Run:
```bash
echo '{"session_id":"smoke1","cwd":"'"$PWD"'"}' | BEACON_URL=https://invalid.example BEACON_TOKEN=x node src/beacon.js start --tool claude-code
```
Expected: exits 0; `~/.beacon-queue.jsonl` now contains a `/session` line (network failed, queued — proving non-blocking behavior).

- [ ] **Step 7: Commit**

```bash
git add src/beacon-core.js src/beacon.js tests/beacon-core.test.js
git commit -m "feat: beacon core command runner + CLI wrapper"
```

---

### Task 12: `where` query CLI

**Files:**
- Create: `src/where-format.js`
- Create: `src/where.js`
- Test: `tests/where-format.test.js`

**Interfaces:**
- Consumes: nothing from prior tasks.
- Produces:
  - `formatWhereTable(sessions: object[]): string` — one row per session: `environment`, `tab`, `tool`, `note`, `lastSeen`, and a `[closed]` marker when `status === 'closed'`. Empty list → `"No live sessions for that project."`.
- `src/where.js` is the thin CLI: `where <project>` → `client.getWhere(project)` → prints `formatWhereTable`.

- [ ] **Step 1: Write the failing test** — `tests/where-format.test.js`

```javascript
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatWhereTable } from '../src/where-format.js';

test('empty list yields a friendly message', () => {
  assert.equal(formatWhereTable([]), 'No live sessions for that project.');
});

test('rows include environment, tool, note and closed marker', () => {
  const out = formatWhereTable([
    { environment: 'local', tab: 't1', tool: 'claude-code', note: 'add auth', lastSeen: '2026-07-01T05:00:00.000Z', status: 'active' },
    { environment: 'vm:todo-builder', tab: 't2', tool: 'pi', note: 'research', lastSeen: '2026-07-01T04:00:00.000Z', status: 'closed' },
  ]);
  assert.ok(out.includes('local'));
  assert.ok(out.includes('add auth'));
  assert.ok(out.includes('vm:todo-builder'));
  assert.ok(out.includes('[closed]'));
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/where-format.test.js`
Expected: FAIL — module not found.

- [ ] **Step 3: Write minimal implementation** — `src/where-format.js`

```javascript
export function formatWhereTable(sessions) {
  if (!sessions.length) return 'No live sessions for that project.';
  return sessions.map((s) => {
    const closed = s.status === 'closed' ? ' [closed]' : '';
    return `${s.environment}\t${s.tab}\t${s.tool}\t${s.note || '(no note yet)'}\t${s.lastSeen}${closed}`;
  }).join('\n');
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/where-format.test.js`
Expected: PASS (2 tests).

- [ ] **Step 5: Write the thin CLI** — `src/where.js`

```javascript
#!/usr/bin/env node
import { createRegistryClient } from './registry-client.js';
import { formatWhereTable } from './where-format.js';

const project = process.argv[2];
if (!project) { console.error('usage: where <project>'); process.exit(1); }

const client = createRegistryClient({
  baseUrl: process.env.BEACON_URL,
  token: process.env.BEACON_TOKEN,
  queuePath: '/dev/null',
  fetchImpl: fetch,
  fs: await import('node:fs'),
});

const { sessions } = await client.getWhere(project);
console.log(formatWhereTable(sessions));
```

- [ ] **Step 6: Commit**

```bash
git add src/where-format.js src/where.js tests/where-format.test.js
git commit -m "feat: where CLI + table formatting"
```

---

### Task 13: Hook wiring + install (Claude Code + Pi) — includes MANUAL verification

**Files:**
- Create: `hooks/claude-settings.snippet.json`
- Create: `hooks/pi-hooks.md`
- Create: `INSTALL.md`

**Interfaces:**
- Consumes: `src/beacon.js` CLI (subcommands `start`, `prompt`, `beat`, `end`).
- Produces: copy-paste hook configuration + an install/verify guide.

- [ ] **Step 1: Create the Claude Code hook snippet** — `hooks/claude-settings.snippet.json`

Merge this into `~/.claude/settings.json` (replace `/abs/path/to/session-beacon`). Each hook pipes the hook JSON on stdin to `beacon`; `UserPromptSubmit` and `PostToolUse` double as heartbeats.

```json
{
  "hooks": {
    "SessionStart": [
      { "hooks": [ { "type": "command", "command": "node /abs/path/to/session-beacon/src/beacon.js start --tool claude-code" } ] }
    ],
    "UserPromptSubmit": [
      { "hooks": [ { "type": "command", "command": "node /abs/path/to/session-beacon/src/beacon.js prompt --tool claude-code" } ] }
    ],
    "PostToolUse": [
      { "hooks": [ { "type": "command", "command": "node /abs/path/to/session-beacon/src/beacon.js beat --tool claude-code" } ] }
    ],
    "SessionEnd": [
      { "hooks": [ { "type": "command", "command": "node /abs/path/to/session-beacon/src/beacon.js end --tool claude-code" } ] }
    ]
  }
}
```

- [ ] **Step 2: MANUAL — verify Pi's hook mechanism.** Check Pi's docs/config for session-start / prompt / session-end hooks (equivalent to Claude Code's). Record findings in `hooks/pi-hooks.md`:
  - If Pi has hooks: write the exact Pi config that calls `beacon start/prompt/beat/end --tool pi`.
  - If Pi has **no** hooks: document the fallback — a shell wrapper `pi-beacon` that runs `beacon start --tool pi` (synthesizing `{session_id, cwd}` from `$$` and `$PWD` piped as JSON), then `exec pi "$@"`, with a `trap 'beacon end --tool pi' EXIT`. Provide the wrapper script text.

Template `hooks/pi-hooks.md`:

```markdown
# Pi hook wiring

Pi hook support: [confirmed / not available] (checked YYYY-MM-DD)

## If hooks are supported
<exact Pi config here, calling: node /abs/path/to/session-beacon/src/beacon.js <cmd> --tool pi>

## Fallback wrapper (if no hooks)
Save as `pi-beacon` on PATH:

    #!/usr/bin/env bash
    payload=$(printf '{"session_id":"pi-%s","cwd":"%s"}' "$$" "$PWD")
    echo "$payload" | node /abs/path/to/session-beacon/src/beacon.js start --tool pi
    trap 'echo "$payload" | node /abs/path/to/session-beacon/src/beacon.js end --tool pi' EXIT
    exec pi "$@"
```

- [ ] **Step 3: Create `INSTALL.md`**

```markdown
# Install

1. Requirements: Node 18+ on every machine/VM (`node --version`).
2. Set these env vars in your shell rc **on the Mac and in each VM's dotfiles**:

       export BEACON_URL="https://session-beacon.<you>.workers.dev"
       export BEACON_TOKEN="<same token as the worker secret>"
       # VMs only — label the environment:
       export BEACON_ENV="vm:<name>"

3. Claude Code: merge `hooks/claude-settings.snippet.json` into `~/.claude/settings.json`
   (replace the absolute path). Restart Claude Code.
4. Pi: follow `hooks/pi-hooks.md`.
5. Query anytime:  `node /abs/path/to/session-beacon/src/where.js <project>`
   (or symlink `src/where.js` onto your PATH as `where`).
```

- [ ] **Step 4: MANUAL — end-to-end verification.**
  - Start a Claude Code session in a git repo → tab renames to the project + turns its project color; `node src/where.js <project>` lists it as `local`/`vm:<name>` `active`.
  - Send a first prompt → tab title gains the prompt text; `where` shows the note.
  - End the session → tab turns **red**; `where` shows `[closed]`; after ~30 min the entry disappears.
  - Kill a tab without clean exit → entry auto-expires via TTL (no zombie).
  - Confirm recolor happened **without a supacode restart**.

- [ ] **Step 5: Commit**

```bash
git add hooks/claude-settings.snippet.json hooks/pi-hooks.md INSTALL.md
git commit -m "feat: hook wiring for Claude Code + Pi, install + verify guide"
```

---

## Notes for the implementer

- **Task order & dependencies:** Tasks 2–12 are pure code and can be built/tested entirely on the VM with `node --test`. Task 1 (spike) and the MANUAL steps in Tasks 9 & 13 require the Mac / a Cloudflare account and a running Worker. If those environments aren't available in the execution session, complete all code tasks, run the full test suite, and leave the MANUAL steps clearly flagged as pending for the user.
- **Whole-suite check** after each task: `npm test` (runs `node --test` over `tests/`) must stay green.
