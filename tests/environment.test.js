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
