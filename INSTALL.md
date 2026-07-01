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
