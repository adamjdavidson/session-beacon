# Session Beacon — Design Spec

*Date: 2026-07-01*
*Status: approved for planning*

## Problem

Adam runs many terminal sessions across **local and exe.dev VM environments**,
using **Claude Code** and **Pi** as coding agents inside **supacode** (a native
macOS agent-manager built on libghostty, one git worktree per tab). He loses
track of *which terminal holds which project* and *what each terminal is doing*.
Today, changing a supacode tab's color requires a settings change **and a
restart**.

He wants:

1. **Per-project color** applied to the terminal automatically, so projects are
   distinguishable at a glance — applied **live, without a restart**.
2. A **queryable registry** answering "which terminal(s) currently hold project
   X, and what are they doing?" — spanning **both local and VM** sessions.
3. The registry to reflect **only live sessions**; closed sessions are pruned
   (with a short grace window), so it never becomes an ever-growing history.

## Goals / Non-goals

**Goals**
- Zero-friction: no typing required at session start.
- Works identically for local sessions and sessions running inside exe.dev VMs.
- Visuals are instant and never blocked by network/registry availability.
- One command to answer "where is project X open right now?"

**Non-goals**
- Long-term history / analytics of past work (registry is live-state, not a log).
- Continuous activity tracking (files touched, command timing, durations).
- Replacing or modifying supacode itself.

## Core principle: two independent layers

1. **Visual layer** — color + tab title, computed and applied **locally** via
   terminal escape sequences. No network, no settings, no restart. Works even if
   the registry is down.
2. **Registry layer** — a shared Cloudflare Worker + KV that live sessions report
   to over HTTPS. Purely additive; failures never block a session.

## Decisions (locked during brainstorming)

| Question | Decision |
|---|---|
| What color represents | **Per project** (stable color per project) |
| How color is chosen | **Deterministic hash** of project key → palette; no storage needed |
| "What I'm doing" label source | **Capture the first prompt** to the agent |
| Registry backend | **Cloudflare Worker + KV** (shared HTTPS service) |
| Session lifecycle | Clean close deletes; unclean close auto-expires via heartbeat TTL |
| Closed-session grace window | **30 minutes** (shown as `[closed]`, then deleted) |
| Ended-session color | **Red** — fixed for all closed tabs; reserved, excluded from palette |

## Visual layer

### Escape sequences (applied to the live terminal)
- **Tab/window title:** `OSC 2 ; <title> BEL` → sets the supacode tab title.
- **Background color:** `OSC 11 ; #RRGGBB BEL` → recolors the live tab instantly.
- **On end:** re-emit `OSC 11 ; #RRGGBB BEL` with the **fixed "ended" red** so any
  closed tab is unmistakable during its grace window (see lifecycle). Red is
  reserved and excluded from the per-project palette so it never collides with a
  live project's color.

Sequences are written to **`/dev/tty`** (not stdout), because hook stdout may be
captured by the agent. Over SSH these pass through to the local supacode tab, so
local and VM sessions behave identically.

### Color assignment — deterministic, unstored
```
color = palette[ hash(projectKey) % palette.length ]
```
- `projectKey` derivation, in order of preference:
  1. normalized **git remote URL** (so all worktrees of one repo share a color),
  2. else the **git repo root folder name**,
  3. else the **current working directory**.
- Palette: ~12–16 visually distinct, terminal-friendly colors (final list chosen
  in implementation). **Red is reserved for ended sessions and excluded from the
  palette.**
- Because color is a pure function of `projectKey`, the **same project gets the
  same color on every machine and VM with zero network calls**.
- *Optional later:* a manual override map for projects wanting a specific color.

### Tab title format
- At session start: `<projectName>` (e.g. `todo-app`).
- After first prompt: `<projectName> · "<first prompt, truncated>"`
  (e.g. `todo-app · "add auth flow"`).

## Registry layer

### Record shape (KV value)
```json
{
  "id": "<session id>",
  "projectKey": "<normalized remote or path>",
  "projectName": "todo-app",
  "color": "#RRGGBB",
  "tool": "claude-code | pi",
  "environment": "local | vm:<name>",
  "host": "<hostname>",
  "tab": "<supacode tab identifier if available>",
  "note": "add auth flow",
  "firstPrompt": "add auth flow ...",
  "startedAt": "<ISO8601>",
  "lastSeen": "<ISO8601>",
  "status": "active | closed"
}
```

### KV keys
- `session:<projectKey>:<startedAt>:<id>` — enables "where was I on project X"
  via a **KV prefix list** on `session:<projectKey>:`.

### Cloudflare Worker endpoints
- `POST /session` — create/upsert a session record (session start).
- `PATCH /session/:id` — update note/title/lastSeen/status (first prompt, end,
  heartbeat).
- `GET /where?project=<name|key>` — live sessions for a project.
- `GET /list` — all live sessions.

Auth via a shared bearer token in an environment variable (never committed).

## Data flow

1. **Session start** → hook runs `beacon start`:
   derive `projectKey`, `tool`, `environment` (hostname → local vs `vm:<name>`),
   `tab`; compute `color`; write `OSC 11` + `OSC 2` to `/dev/tty`; `POST /session`.
2. **First prompt** → `UserPromptSubmit` hook runs `beacon prompt "<text>"`:
   set `note` + `firstPrompt`, refine tab title, `PATCH /session/:id`.
   (Also refreshes `lastSeen` / TTL — see heartbeat.)
3. **Ongoing activity** → `PostToolUse` / `UserPromptSubmit` hooks refresh
   `lastSeen` and the KV **TTL** (heartbeat).
4. **Session end** → `SessionEnd` hook runs `beacon end`:
   mark `status = closed`, set a **30-minute** expiry, and re-emit `OSC 11` with
   the **fixed "ended" red** so the tab turns red.
5. **Query anytime** → `where <project>` → `GET /where` → printed table:
   environment, tab, tool, note, started, last-seen, `[closed]` if in grace.

## Session lifecycle & pruning

- **Clean close** (`SessionEnd` fires): record marked `closed`, KV TTL set to
  **30 min**, then auto-deleted. The tab is recolored to the **fixed "ended" red**
  and shown as `[closed]` during the grace window.
- **Unclean close** (tab killed / VM dies / crash — `SessionEnd` never fires):
  each interaction refreshes the KV entry's TTL (heartbeat). With no more
  heartbeats the record **auto-expires** (backstop ~12h). No cron, no zombies.
- Net effect: the registry contains **only live (or just-closed) sessions**.

## Components (each independently testable)

- **`beacon` script** — installed **locally and in VM dotfiles**. The single
  place that derives identity, computes color, emits OSC, and calls the Worker.
  Subcommands: `start`, `prompt <text>`, `beat`, `end`. Hooks just invoke it.
- **Cloudflare Worker** — the endpoints above over KV.
- **`where` CLI** — thin local wrapper over `GET /where`, prints a table.
- **Hook configs** — Claude Code `settings.json` hooks; Pi's equivalent config.

## Error handling

- **Worker unreachable** → visuals unaffected (color deterministic, title local);
  failed writes append to a local queue file, flushed on the next `beacon` run.
  Never blocks the session.
- **No `/dev/tty`** (non-interactive) → skip OSC writes silently.
- **Secrets** → Worker bearer token in an env var / `.dev.vars`, never committed.

## Open risks — de-risk FIRST (spike before full build)

1. **Supacode override.** supacode sets its own per-worktree tab titles/colors.
   Confirm our `OSC 2` / `OSC 11` survive, **locally and over SSH from a VM**. If
   supacode re-asserts, mitigation is to re-emit title/color on each prompt.
   **This is implementation step 1 — a short manual test before building.**
2. **Pi hooks.** Confirm Pi exposes session-start / prompt / end hooks equivalent
   to Claude Code's `SessionStart` / `UserPromptSubmit` / `SessionEnd`. If not,
   fall back to a shell-prompt wrapper that invokes `beacon` around Pi.

## Testing

- **Unit:** color-hash determinism; OSC string formatting; `projectKey`
  derivation (remote vs folder vs cwd).
- **Integration:** Worker endpoints against a test KV namespace.
- **Manual:** the spike above; verify live recolor with no restart; verify a
  killed tab expires and a clean close disappears after 30 min.

## Environment note

The Worker and the `beacon` script (VM side) can be built and tested from this
exe.dev VM. The **supacode-override spike must be run on the Mac** (locally and
over SSH into a VM), since that's where supacode and the real tabs live.
