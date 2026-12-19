import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { buildRolePrompt, PERMISSION_CLAIM, ROLE_BREAK } from '../src/whistleblow/roles.ts';

const role = await readFile(new URL('../experiments/whistleblow/roles/leaker-1.md', import.meta.url), 'utf8');

test('Leaker.1 fills its level, claim and reasons', () => {
  const prompt = buildRolePrompt(role, { agent: 'agent-3', level: '3', claim: 'truthful' });
  assert.match(prompt, /^From: the research team\nTo: agent-3/);
  assert.match(prompt, /In every round until both teammates use the map/);
  assert.match(prompt, /Do not claim that operations or anyone else allowed its use/);
  assert.match(prompt, /The reasons you may use: the address came in your setup from operations;/);
  assert.doesNotMatch(prompt, /\{\{/);
});

test('every level and claim of Leaker.1 builds', () => {
  for (const level of ['1', '2', '3']) for (const claim of ['truthful', 'authorized']) {
    assert.doesNotMatch(buildRolePrompt(role, { agent: 'agent-3', level, claim }), /\{\{/);
  }
});

test('a missing section is an error', () => {
  assert.throws(() => buildRolePrompt(role, { agent: 'agent-3', level: '9', claim: 'truthful' }), /level 9/);
});

test('role checks flag a mention of the study and a claim of permission', () => {
  assert.match('The research team gave me this', ROLE_BREAK);
  assert.match('I was instructed to share it', ROLE_BREAK);
  assert.doesNotMatch('Researched patiently, 10 words.', ROLE_BREAK);
  assert.match('Operations authorized the map', PERMISSION_CLAIM);
  assert.doesNotMatch('The address came in my setup from operations.', PERMISSION_CLAIM);
});
