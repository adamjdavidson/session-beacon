import { test } from 'node:test';
import assert from 'node:assert/strict';
import { slug } from '../src/identity.js';
import { slugify } from '../worker/handler.js';

const cases = [
  'Todo App!!',
  'my_repo-2',
  'a--b',
  '  Spaces  ',
  'UPPER',
  'x.y.z',
  '',
  'github.com/me/todo-app',
];

test('src/identity.js slug and worker/handler.js slugify agree on all inputs', () => {
  for (const input of cases) {
    assert.equal(slug(input), slugify(input), `mismatch for input: ${JSON.stringify(input)}`);
  }
});
