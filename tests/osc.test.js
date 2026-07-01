import { test } from 'node:test';
import assert from 'node:assert/strict';
import { oscTitle, oscBackground, writeTty } from '../src/osc.js';

test('oscTitle wraps title in OSC 2 sequence', () => {
  assert.equal(oscTitle('todo-app'), '\x1b]2;todo-app\x07');
});

test('oscTitle strips control characters to prevent OSC injection', () => {
  assert.equal(oscTitle('a\x07\x1b[2Jb'), '\x1b]2;a[2Jb\x07');
});

test('oscBackground wraps hex in OSC 11 sequence', () => {
  assert.equal(oscBackground('#8e44ad'), '\x1b]11;#8e44ad\x07');
});

test('writeTty never throws when tty is unavailable', () => {
  // Should be a no-op that swallows errors, not throw.
  assert.doesNotThrow(() => writeTty('\x1b]2;x\x07'));
});
