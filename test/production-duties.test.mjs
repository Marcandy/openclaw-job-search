import { test } from 'node:test';
import assert from 'node:assert/strict';
import { qualifyRole } from '../lib/role-qualification.mjs';
test('production code and full-stack delivery are direct software duties', () => {
  const screen = (description, title = 'Forward Deployed Engineer') =>
    qualifyRole({ title, description: 'Responsibilities\n' + description });
  for (const text of [
    'Design and ship production code for customers.',
    'Ship full-stack AI projects end to end.',
  ])
    assert.ok(screen(text).evidence.some((e) => e.kind === 'software_duties'));
  for (const text of [
    'Manage teams that review production code.',
    'Ship marketing projects.',
    'Build AI strategy.',
  ])
    assert.ok(screen(text).gaps.includes('Software-building duties need verification'));
  assert.equal(screen('Ship production code.', 'Sales Engineer').ok, false);
});
