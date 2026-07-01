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
