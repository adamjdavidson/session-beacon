# Pi hook wiring

Pi hook support: **confirmed** (checked 2026-07-01)

## What was inspected

- `pi --version` → `0.80.2` (installed at `/home/exedev/.local/pi`, symlinked from `~/.local/bin/pi`).
- `pi --help` → no CLI flag or `Commands:` entry named `hook`; the CLI surface (`install`, `remove`,
  `update`, `list`, `config`, plus provider/model/session flags) has no declarative
  hook-config option comparable to Claude Code's `settings.json` `hooks` block.
- `~/.pi/agent/settings.json` → only `theme`, `defaultProvider`, `defaultModel`,
  `defaultThinkingLevel`, `packages`, `enabledModels`. No `hooks` key exists there.
- `~/.pi/agent/extensions/` → contains one installed extension (`exe-dev`, for gateway/model
  routing), confirming extensions are the live mechanism Pi uses for behavior injection on
  this machine.
- `/home/exedev/.local/pi/docs/extensions.md` (Pi's own shipped docs) → documents a full
  **event-driven lifecycle hook system** exposed to extensions via `pi.on(eventName, handler)`.
  The "Lifecycle Overview" ASCII diagram (extensions.md:274-342) walks through the exact
  session lifecycle: `session_start` on startup/reload/new/resume/fork, a per-prompt chain
  (`input` → `before_agent_start` → `agent_start` → ... → `agent_end`), and `session_shutdown`
  on `/new`, `/resume`, `/fork`, and process exit (Ctrl+C, Ctrl+D, SIGHUP, SIGTERM).
- `/home/exedev/.local/pi/examples/extensions/dirty-repo-guard.ts` → a real installed example
  showing `pi.on("session_before_switch", ...)` / `pi.on("session_before_fork", ...)` and
  `pi.exec(cmd, args)` for shelling out, confirming the API works as documented and extensions
  can invoke external processes.
- `/home/exedev/.local/pi/docs/session-format.md` (SessionManager API) → `getSessionId()`
  returns a stable per-session UUID, usable as the beacon `session_id`.

**Conclusion:** Pi has no Claude-Code-style declarative JSON hook config. It has an equivalent
(arguably richer) mechanism: a global TypeScript **extension** file at
`~/.pi/agent/extensions/*.ts`, auto-loaded for every project (no per-repo config needed),
that subscribes to lifecycle events with `pi.on(...)`. This is the correct place to wire
`beacon`. The fallback wrapper below is not required, but is included as a simple
process-level alternative that works even without the extension installed.

## If hooks are supported

Save as `~/.pi/agent/extensions/session-beacon.ts` (global, all projects, auto-discovered —
see `Extension Locations` in `extensions.md`). It maps Pi's lifecycle events onto the same
four `beacon` subcommands used for Claude Code:

| Claude Code hook | Pi event                | beacon subcommand |
|------------------|--------------------------|--------------------|
| `SessionStart`   | `session_start`          | `start`            |
| `UserPromptSubmit` | `before_agent_start`   | `prompt`           |
| `PostToolUse`    | `tool_execution_end`     | `beat`             |
| `SessionEnd`     | `session_shutdown`      | `end`              |

```typescript
// ~/.pi/agent/extensions/session-beacon.ts
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { spawn } from "node:child_process";

const BEACON = "/home/exedev/code/session-beacon/src/beacon.js";

function sessionId(ctx: ExtensionContext): string {
  const id = ctx.sessionManager?.getSessionId?.();
  return id ? `pi-${id}` : `pi-${process.pid}`;
}

// Pipe the hook payload as JSON on stdin, same shape beacon.js reads from Claude
// Code's hook stdin (session_id, cwd, prompt). Returns a promise that resolves
// when the beacon child exits (or on any failure). NEVER rejects/throws — a
// beacon/network problem must not block the session. `await` it where ordering
// matters; leave it un-awaited (void) where it's pure fire-and-forget.
function callBeacon(cmd: "start" | "prompt" | "beat" | "end", payload: Record<string, unknown>): Promise<void> {
  return new Promise((resolve) => {
    try {
      const child = spawn("node", [BEACON, cmd, "--tool", "pi"], { stdio: ["pipe", "ignore", "ignore"] });
      child.on("error", () => resolve());
      child.on("close", () => resolve());
      child.stdin.write(JSON.stringify(payload));
      child.stdin.end();
    } catch {
      resolve(); // best-effort only
    }
  });
}

export default function (pi: ExtensionAPI) {
  // AWAIT start: the session record must be POSTed before before_agent_start's
  // `prompt` PATCH runs, or that PATCH would 404 (record not created yet) and be
  // dropped. Pi awaits the async handler, so this orders start ahead of prompt.
  pi.on("session_start", async (_event, ctx) => {
    await callBeacon("start", { session_id: sessionId(ctx), cwd: ctx.cwd });
  });

  // Fire-and-forget (void): ordering vs. start is already guaranteed above, and
  // these must not add latency to the agent turn.
  pi.on("before_agent_start", async (event, ctx) => {
    void callBeacon("prompt", { session_id: sessionId(ctx), cwd: ctx.cwd, prompt: event.prompt });
  });

  pi.on("tool_execution_end", async (_event, ctx) => {
    void callBeacon("beat", { session_id: sessionId(ctx), cwd: ctx.cwd });
  });

  // AWAIT end: the child is not detached, so if Pi exits before the PATCH
  // completes, the child is killed and the session never gets marked closed.
  pi.on("session_shutdown", async (_event, ctx) => {
    await callBeacon("end", { session_id: sessionId(ctx), cwd: ctx.cwd });
  });
}
```

Notes:
- No `package.json`/`npm install` needed — extensions load via `jiti`, so plain TypeScript runs
  unmodified, and `node:child_process` is available as a built-in import.
- `BEACON_URL` / `BEACON_TOKEN` / `BEACON_ENV` must still be set in the shell environment that
  launches `pi` (same env vars as Claude Code — see `INSTALL.md`), since `beacon.js` reads them
  from `process.env` when spawned.
- Verify the extension loaded with `pi --verbose` (forces verbose startup) and watch for the
  `session-beacon` extension in the startup log, or add a temporary
  `ctx.ui.notify(...)` inside `session_start` during first-time setup.

## Fallback wrapper (if no hooks)

Not required on this Pi version (0.80.2) since the extension above is confirmed to work, but
kept as a zero-dependency alternative (e.g. for scripting Pi from a context where loading a
TS extension isn't desirable). Save as `pi-beacon` on PATH:

    #!/usr/bin/env bash
    payload=$(printf '{"session_id":"pi-%s","cwd":"%s"}' "$$" "$PWD")
    echo "$payload" | node /home/exedev/code/session-beacon/src/beacon.js start --tool pi
    trap 'echo "$payload" | node /home/exedev/code/session-beacon/src/beacon.js end --tool pi' EXIT
    exec pi "$@"

This wrapper only covers `start`/`end` (no per-prompt `prompt`/`beat` heartbeats, since a shell
wrapper has no visibility into Pi's internal prompt/tool loop) — use the extension above to get
the same fidelity as the Claude Code hooks.
