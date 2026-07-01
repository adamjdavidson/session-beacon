import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isTrivialPrompt, cleanLabel, generateTag } from '../src/tagger.js';

test('isTrivialPrompt flags control replies and very short text', () => {
  assert.equal(isTrivialPrompt('yes'), true);
  assert.equal(isTrivialPrompt('  Continue  '), true);
  assert.equal(isTrivialPrompt('ok'), true);
  assert.equal(isTrivialPrompt('refactor the auth module'), false);
});

test('cleanLabel strips quotes/period and caps length', () => {
  assert.equal(cleanLabel('"Editing knowledge-based architecture."'), 'Editing knowledge-based architecture');
  assert.equal(cleanLabel('one two three four five six seven eight'), 'one two three four five six');
});

test('generateTag returns a cleaned label from an OpenAI-style response', async () => {
  const fetchImpl = async (url, opts) => {
    assert.ok(url.endsWith('/chat/completions'));
    assert.equal(JSON.parse(opts.body).model, 'm1');
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: 'Building an agent monitoring system' } }] }) };
  };
  const tag = await generateTag({ prompt: 'help me build a system to watch my agents', endpoint: 'http://x/v1', token: 't', model: 'm1', fetchImpl });
  assert.equal(tag, 'Building an agent monitoring system');
});

test('generateTag returns null on non-ok response', async () => {
  const fetchImpl = async () => ({ ok: false, status: 500, json: async () => ({}) });
  assert.equal(await generateTag({ prompt: 'x', endpoint: 'http://x/v1', token: 't', model: 'm', fetchImpl }), null);
});

test('generateTag returns null when fetch throws', async () => {
  const fetchImpl = async () => { throw new Error('offline'); };
  assert.equal(await generateTag({ prompt: 'x', endpoint: 'http://x/v1', token: 't', model: 'm', fetchImpl }), null);
});
