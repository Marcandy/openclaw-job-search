import { suggestMuse } from '../lib/muse-provider.mjs';
const question = {
  key: 'sample',
  type: 'textarea',
  required: true,
  label: 'Describe a time you led a team',
};
const context = [
  {
    id: 'sample',
    text: 'I led a team during a synthetic project.',
    reuse: { topic: 'leadership', type: 'textarea' },
  },
];
const { metrics } = await suggestMuse([question], context, { mode: 'shadow' });
console.log(JSON.stringify(metrics));
if (metrics.matches !== 1) process.exitCode = 1;
