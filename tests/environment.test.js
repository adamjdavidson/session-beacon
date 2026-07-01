import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectEnvironment } from '../src/environment.js';

test('explicit override wins', () => {
  assert.equal(detectEnvironment({ hostname: 'anything', override: 'vm:todo-builder' }), 'vm:todo-builder');
});

test('any hostname without an override defaults to local', () => {
  assert.equal(detectEnvironment({ hostname: 'exe-vm-1234.internal' }), 'local');
});

test('override still wins regardless of hostname', () => {
  assert.equal(detectEnvironment({ hostname: 'exe-vm-1234.internal', override: 'vm:todo-builder' }), 'vm:todo-builder');
});
