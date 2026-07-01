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
5. Query anytime:  `node /home/exedev/code/session-beacon/src/where.js <project>`
   (or symlink `src/where.js` onto your PATH as `where`).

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

## Known limitations

- Sessions in different repos that share a folder name (and have no distinct
  git remote) group under one project name/color.
- The offline queue file is shared per-machine; concurrent hooks writing it
  can rarely lose a queued offline update (best-effort by design — the
  registry is additive and never blocks a session).
- Queue writes are best-effort: if the queue file itself is unwritable (disk
  full/permissions), that one offline update is dropped rather than blocking
  the session.
