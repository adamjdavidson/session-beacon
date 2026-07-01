#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { execFileSync, spawn } from 'node:child_process';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createRegistryClient } from './registry-client.js';
import { writeTty } from './osc.js';
import { runBeacon } from './beacon-core.js';
import { generateTag } from './tagger.js';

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
const cwd = hook.cwd || arg('cwd') || process.cwd();
const sid = hook.session_id || arg('session') || `${hostname()}-${cwd}`;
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
    hook: { session_id: sid, cwd, tab: hook.tab },
    gitRemote: gitRemote(cwd),
    hostname: hostname(),
    envOverride: process.env.BEACON_ENV || '',
    now: new Date().toISOString(),
    client,
    writeTty,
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
  },
});

if (cmd === 'prompt') {
  const text = arg('text') || hook.prompt || '';
  if (text.trim()) {
    try {
      const self = fileURLToPath(import.meta.url);
      const child = spawn(process.execPath, [self, 'tag', '--tool', arg('tool') || 'claude-code', '--text', text, '--session', sid, '--cwd', cwd],
        { detached: true, stdio: 'ignore', env: process.env });
      child.on('error', () => {});
      child.unref();
    } catch {
      // spawn can throw synchronously (EMFILE/ENFILE). Tagging is best-effort —
      // it must never throw out of the prompt hook.
    }
  }
}
