import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PALETTE, ENDED_RED, colorForProject } from '../src/color.js';

test('ENDED_RED is the reserved red and not in the palette', () => {
  assert.equal(ENDED_RED, '#c0392b');
  assert.ok(!PALETTE.includes(ENDED_RED));
});

test('colorForProject is deterministic', () => {
  assert.equal(colorForProject('github.com/me/todo-app'), colorForProject('github.com/me/todo-app'));
});

test('colorForProject returns a palette color', () => {
  assert.ok(PALETTE.includes(colorForProject('github.com/me/todo-app')));
});

test('different projects can get different colors', () => {
  const a = colorForProject('github.com/me/todo-app');
  const b = colorForProject('github.com/me/research');
  // Not guaranteed distinct in general, but these two specific keys must differ
  // to catch a hash that ignores its input.
  assert.notEqual(a, b);
});
