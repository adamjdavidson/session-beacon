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
