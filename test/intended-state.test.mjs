import test from 'node:test';
import assert from 'node:assert/strict';
import { intendedState, mapRoutineQuestions } from '../lib/daily-policy.mjs';
test('remote work state must match one offered option and never falls back to residence', () => {
  const q = {
    key: 'work',
    required: true,
    type: 'combobox',
    label: 'Please select the location you intend to work from.',
  };
  const role = { cityId: 'us-remote', company: 'Example' };
  const facts = {
    fields: {
      remoteWorkLocation: { value: 'Albany, NY', uses: ['application'], confirmedAt: '2026-01-01' },
      homeState: { value: 'NJ', uses: ['application'] },
    },
  };
  const map = (options) => mapRoutineQuestions([{ ...q, options }], role, facts, {});
  assert.equal(intendedState(q, role, facts).name, 'New York');
  const plan = map(['New Jersey (NJ)', 'New York (NY)']);
  assert.equal(plan.facts.fields[plan.answers.work].value, 'New York (NY)');
  for (const options of [[], ['New Jersey (NJ)'], ['NY', 'New York']])
    assert.equal(map(options).blocked[0].reason, 'unverified_work_state');
  facts.fields.remoteWorkLocation.employer = 'Other';
  assert.equal(map(['NY']).blocked.length, 1);
});
