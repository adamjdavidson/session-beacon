import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeRemote, deriveProjectKey, projectName, slug } from '../src/identity.js';

test('normalizeRemote handles ssh form', () => {
  assert.equal(normalizeRemote('git@github.com:me/todo-app.git'), 'github.com/me/todo-app');
});

test('normalizeRemote handles https form', () => {
  assert.equal(normalizeRemote('https://github.com/me/todo-app.git'), 'github.com/me/todo-app');
});

test('normalizeRemote keeps the port intact for scp-style ssh remotes with a port', () => {
  assert.equal(normalizeRemote('ssh://git@example.com:2222/team/repo.git'), 'example.com:2222/team/repo');
});

test('normalizeRemote still rewrites plain scp-style host:path remotes', () => {
  assert.equal(normalizeRemote('git@github.com:me/todo-app.git'), 'github.com/me/todo-app');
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
