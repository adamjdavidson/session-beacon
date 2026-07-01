# Session Beacon — Activity Tagging (follow-up plan)

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:subagent-driven-development. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Make the registry `note` a short generated *activity tag* (e.g. "Editing knowledge-based architecture") instead of the raw prompt — regenerated each substantive prompt, without adding latency to the session.

**Architecture:** `beacon prompt` stays instant (paints title with the truncated prompt for immediate feedback + heartbeats lastSeen; it no longer writes the note). It then spawns a **detached** `beacon tag` process that calls a fast model via the local **hermes proxy** (OpenAI-compatible), and PATCHes `note` = the tag (and refines the title). If the model call fails or the proxy is unreachable, it falls back to the truncated prompt. This retires Cursor finding #3 (the note is now owned by the tagger, not overwritten by raw prompts).

**Tech Stack:** Node.js (ESM, no runtime deps), `node:test`, hermes proxy (`hermes proxy start`, 127.0.0.1:8645, provider nous), systemd user service.

## Global Constraints

- Node.js ESM only; NO runtime dependencies; tests `node:test` + `node:assert/strict` (`node --test`).
- Tagging must NEVER block a session and NEVER throw out of a hook — every failure path falls back silently.
- Model call goes to an OpenAI-compatible `POST <endpoint>/chat/completions` (the hermes proxy). Any bearer token works (the proxy attaches real Nous creds).
- Config via env (with defaults): `BEACON_TAG_ENDPOINT` (default `http://127.0.0.1:8645/v1`), `BEACON_TAG_MODEL` (default `google/gemini-3.1-flash-lite`), `BEACON_TAG_TOKEN` (default `beacon`). If `BEACON_TAG_ENDPOINT` is empty AND no default reachable, tagging is skipped (fallback to truncated prompt).
- A tag is ≤ 6 words / ≤ 48 chars, single line, no surrounding quotes.

---

### Task T1: Tag generation module

**Files:**
- Create: `src/tagger.js`
- Test: `tests/tagger.test.js`

**Interfaces:**
- Produces:
  - `isTrivialPrompt(text: string): boolean` — true for empty/very short (≤ 3 chars) or common control replies (`yes`, `no`, `ok`, `okay`, `continue`, `go`, `y`, `n`, `sure`, `thanks`), case-insensitive/trimmed.
  - `cleanLabel(raw: string): string` — trim, take first line, strip surrounding quotes/backticks, strip trailing period, collapse whitespace, cap to 6 words then 48 chars.
  - `async generateTag({ prompt, endpoint, token, model, fetchImpl, timeoutMs = 8000 }): Promise<string|null>` — POST `${endpoint}/chat/completions` with an OpenAI chat body (system instruction + the prompt), return `cleanLabel(choices[0].message.content)`, or `null` on any failure (non-ok, network, timeout, missing content, empty label).

- [ ] **Step 1: Write the failing test** — `tests/tagger.test.js`

```javascript
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isTrivialPrompt, cleanLabel, generateTag } from '../src/tagger.js';

test('isTrivialPrompt flags control replies and very short text', () => {
  assert.equal(isTrivialPrompt('yes'), true);
  assert.equal(isTrivialPrompt('  Continue  '), true);
  assert.equal(isTrivialPrompt('ok'), true);
  assert.equal(isTrivialPrompt('refactor the auth module'), false);
});

test('cleanLabel strips quotes/period and caps length', () => {
  assert.equal(cleanLabel('"Editing knowledge-based architecture."'), 'Editing knowledge-based architecture');
  assert.equal(cleanLabel('one two three four five six seven eight'), 'one two three four five six');
});

test('generateTag returns a cleaned label from an OpenAI-style response', async () => {
  const fetchImpl = async (url, opts) => {
    assert.ok(url.endsWith('/chat/completions'));
    assert.equal(JSON.parse(opts.body).model, 'm1');
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: 'Building an agent monitoring system' } }] }) };
  };
  const tag = await generateTag({ prompt: 'help me build a system to watch my agents', endpoint: 'http://x/v1', token: 't', model: 'm1', fetchImpl });
  assert.equal(tag, 'Building an agent monitoring system');
});

test('generateTag returns null on non-ok response', async () => {
  const fetchImpl = async () => ({ ok: false, status: 500, json: async () => ({}) });
  assert.equal(await generateTag({ prompt: 'x', endpoint: 'http://x/v1', token: 't', model: 'm', fetchImpl }), null);
});

test('generateTag returns null when fetch throws', async () => {
  const fetchImpl = async () => { throw new Error('offline'); };
  assert.equal(await generateTag({ prompt: 'x', endpoint: 'http://x/v1', token: 't', model: 'm', fetchImpl }), null);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/tagger.test.js`
Expected: FAIL — module not found.

- [ ] **Step 3: Write minimal implementation** — `src/tagger.js`

```javascript
const TRIVIAL = new Set(['yes', 'no', 'ok', 'okay', 'continue', 'go', 'y', 'n', 'sure', 'thanks']);

export function isTrivialPrompt(text) {
  const t = (text || '').trim().toLowerCase();
  if (t.length <= 3) return true;
  return TRIVIAL.has(t);
}

export function cleanLabel(raw) {
  let s = (raw || '').trim().split('\n')[0].trim();
  s = s.replace(/^["'`]+|["'`]+$/g, '').trim();
  s = s.replace(/\.+$/, '').trim();
  s = s.replace(/\s+/g, ' ');
  s = s.split(' ').slice(0, 6).join(' ');
  if (s.length > 48) s = s.slice(0, 48).trim();
  return s;
}

const SYSTEM = 'Summarize the user\'s coding task as a short label of 3-6 words, action-first ' +
  '(e.g. "Editing knowledge-based architecture", "Building an agent monitoring system"). ' +
  'Output ONLY the label — no quotes, no punctuation, no preamble.';

export async function generateTag({ prompt, endpoint, token, model, fetchImpl, timeoutMs = 8000 }) {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res;
    try {
      res = await fetchImpl(`${endpoint}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          model,
          max_tokens: 32,
          temperature: 0.2,
          messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: prompt }],
        }),
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
    if (!res || !res.ok) return null;
    const data = await res.json();
    const content = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
    const label = cleanLabel(content || '');
    return label || null;
  } catch {
    return null;
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/tagger.test.js`
Expected: PASS (5 tests).

- [ ] **Step 5: Commit**

```bash
git add src/tagger.js tests/tagger.test.js
git commit -m "feat: activity-tag generation via OpenAI-compatible endpoint"
```

---

### Task T2: Wire tagging into beacon (`prompt` heartbeats, detached `tag` does the model call)

**Files:**
- Modify: `src/beacon-core.js`
- Modify: `src/beacon.js`
- Test: `tests/beacon-core.test.js` (append + adjust the prompt test)

**Interfaces:**
- `runBeacon` `deps` gains an optional `tagger` — an async fn `(promptText) => Promise<string|null>` (bound to endpoint/model/token by the CLI). Absent in unit tests unless provided.
- Changed `prompt` behavior: `writeTty(oscTitle(`${name} · "${truncate(text)}"`))` for immediate feedback, then `patchSession({ slug, id, patch: { lastSeen: now } })` ONLY — it no longer writes `note`/`firstPrompt`.
- New `tag` command: if `isTrivialPrompt(text)` → return (no-op). Else `const label = await deps.tagger(text)`. If `label` → `writeTty(oscTitle(`${name} · ${label}`))` + `patchSession({ slug, id, patch: { note: label, lastSeen: now } })`. Else fallback → `patchSession({ slug, id, patch: { note: truncate(text), lastSeen: now } })`.
- CLI `src/beacon.js`: after handling `cmd === 'prompt'`, if `text` is non-trivial, spawn a **detached** `node <beacon.js> tag --tool <tool> --text <text>` with the same stdin payload, `unref()`ed, stdio ignored, so it outlives the hook. Building the real `tagger` (for the `tag` command) uses `BEACON_TAG_ENDPOINT` (default `http://127.0.0.1:8645/v1`), `BEACON_TAG_MODEL` (default `google/gemini-3.1-flash-lite`), `BEACON_TAG_TOKEN` (default `beacon`); if endpoint is falsy, `tagger` returns null (→ fallback).

- [ ] **Step 1: Adjust the existing prompt test + add tag tests** — in `tests/beacon-core.test.js`

Replace the existing `'prompt sets note and repaints title with the text'` test with:

```javascript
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
```

- [ ] **Step 2: Run to verify the new/edited tests fail**

Run: `node --test tests/beacon-core.test.js`
Expected: FAIL — `tag` branch not implemented; old prompt test replaced.

- [ ] **Step 3: Implement** — in `src/beacon-core.js`

Add the import at the top:
```javascript
import { isTrivialPrompt } from './tagger.js';
```

Replace the `prompt` branch body with:
```javascript
  if (cmd === 'prompt') {
    writeTty(oscTitle(`${name} · "${truncate(text)}"`));
    await client.patchSession({ slug: projSlug, id, patch: { lastSeen: now } });
    return;
  }

  if (cmd === 'tag') {
    if (isTrivialPrompt(text)) return;
    const label = deps.tagger ? await deps.tagger(text) : null;
    const note = label || truncate(text);
    if (label) writeTty(oscTitle(`${name} · ${label}`));
    await client.patchSession({ slug: projSlug, id, patch: { note, lastSeen: now } });
    return;
  }
```

- [ ] **Step 4: Run to verify pass**

Run: `node --test tests/beacon-core.test.js`
Expected: PASS.

- [ ] **Step 5: Wire the CLI** — in `src/beacon.js`

Add near the other imports:
```javascript
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { generateTag } from './tagger.js';
```

Build a real `tagger` and pass it into `deps` (add to the `deps` object):
```javascript
    tagger: async (promptText) => {
      const endpoint = process.env.BEACON_TAG_ENDPOINT || 'http://127.0.0.1:8645/v1';
      if (!endpoint) return null;
      return generateTag({
        prompt: promptText,
        endpoint,
        token: process.env.BEACON_TAG_TOKEN || 'beacon',
        model: process.env.BEACON_TAG_MODEL || 'google/gemini-3.1-flash-lite',
        fetchImpl: fetch,
      });
    },
```

After the `await runBeacon(...)` call, add the detached spawn for the prompt path:
```javascript
if (cmd === 'prompt') {
  const text = arg('text') || hook.prompt || '';
  if (text.trim()) {
    const self = fileURLToPath(import.meta.url);
    const child = spawn(process.execPath, [self, 'tag', '--tool', arg('tool') || 'claude-code', '--text', text],
      { detached: true, stdio: 'ignore', env: process.env });
    child.on('error', () => {});
    child.unref();
  }
}
```
(The detached child re-reads nothing from stdin — it gets `--text` and `--tool` as args; it still needs `session_id`/`cwd`. Pass them along: include `--session <id>` and `--cwd <cwd>` in the spawn args, and in the arg-parsing path let `hook.session_id`/`hook.cwd` fall back to `arg('session')`/`arg('cwd')` when stdin is empty.)

Concretely, extend the spawn args to `['tag', '--tool', tool, '--text', text, '--session', hook.session_id || '', '--cwd', cwd]`, and where the CLI builds `hook`, use:
```javascript
const sid = hook.session_id || arg('session');
const theCwd = hook.cwd || arg('cwd') || process.cwd();
```
so the detached `tag` process reconstructs the same identity.

- [ ] **Step 6: Smoke-test** (offline; tagger fails → fallback, never blocks)

Run:
```bash
echo '{"session_id":"tagsmoke","cwd":"'"$PWD"'"}' | BEACON_URL=https://invalid.example BEACON_TOKEN=x BEACON_TAG_ENDPOINT= node src/beacon.js tag --text "build a session registry" --tool claude-code
```
Expected: exits 0; a `/session` PATCH line with a fallback note is queued to `~/.beacon-queue.jsonl` (network down → queued), proving non-blocking.

- [ ] **Step 7: Commit**

```bash
git add src/beacon-core.js src/beacon.js tests/beacon-core.test.js
git commit -m "feat: prompt heartbeats + detached tag process writes generated activity label"
```

---

### Task T3: hermes-proxy service + install docs

**Files:**
- Create: `service/hermes-proxy.service`
- Create: `service/README.md`
- Modify: `INSTALL.md`

- [ ] **Step 1: systemd user unit** — `service/hermes-proxy.service`

```ini
[Unit]
Description=hermes OpenAI-compatible proxy for session-beacon activity tags
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
ExecStart=%h/.local/bin/hermes proxy start --provider nous --host 127.0.0.1 --port 8645
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
```

- [ ] **Step 2: service README** — `service/README.md`

```markdown
# hermes proxy service (activity tags)

Session Beacon's activity tags call a fast model through hermes's local
OpenAI-compatible proxy, reusing your Nous Portal credentials (no new API key).

Install (on each machine/VM where hermes runs and you want tags):

    mkdir -p ~/.config/systemd/user
    cp service/hermes-proxy.service ~/.config/systemd/user/
    systemctl --user daemon-reload
    systemctl --user enable --now hermes-proxy.service
    systemctl --user status hermes-proxy.service     # should be active

Verify:

    curl -s http://127.0.0.1:8645/v1/models -H "Authorization: Bearer beacon" | head

Tags are best-effort: on a machine without this proxy reachable, the note
falls back to the truncated prompt automatically.
```

- [ ] **Step 3: extend `INSTALL.md`** — append a "## Activity tags (optional)" section documenting: install the proxy service (point at `service/README.md`), and the three env vars with their defaults:

```markdown
## Activity tags (optional)

The registry `note` can be a short generated label ("Editing knowledge-based
architecture") instead of the raw prompt. It calls a fast model via the hermes
proxy — see `service/README.md` to run it.

Env (all optional; sensible defaults):

    export BEACON_TAG_ENDPOINT="http://127.0.0.1:8645/v1"   # hermes proxy
    export BEACON_TAG_MODEL="google/gemini-3.1-flash-lite"  # any /v1/models id
    export BEACON_TAG_TOKEN="beacon"                        # any bearer token

Tagging is non-blocking and best-effort: if the proxy is unreachable the note
falls back to the truncated prompt, and a session is never delayed.
```

- [ ] **Step 4: Commit**

```bash
git add service/hermes-proxy.service service/README.md INSTALL.md
git commit -m "feat: hermes-proxy systemd unit + activity-tag install docs"
```

---

## Self-review checklist
- Tagging never blocks: `prompt` only heartbeats; the model call runs in a detached, unref'd child; every tagger failure returns null → fallback note. ✓
- Cursor #3 retired: note is written by the tagger, not overwritten by each raw prompt. ✓
- No runtime deps; all model access via the injected `fetchImpl`/`tagger`. ✓
