import { reusableExperience } from './model-answers.mjs';

// Only vocabulary tokens leave the machine. Keep labels, IDs and text local.
const words = new Set(
  'tell us about describe share give provide an example examples of a time you your have when how did what is the most proud biggest difficult successful achieved achievement achievements accomplishment accomplishments impact exceptional performance delivered project projects built designed solved problem technical challenge challenges software engineering system systems complex architecture scale scaled improve improved led lead leading leadership mentored mentor team teammates worked working with others together collaborate collaborated collaboration across teams conflict resolved and or in on at for to from are were that made significant result results'.split(
    ' ',
  ),
);
const topics = ['achievement', 'leadership', 'collaboration', 'technical'];
export function prepareMuse(questions, context) {
  const batch = [];
  for (const q of questions) {
    if (batch.length === 8) break;
    if (
      !q.required ||
      q.kind === 'consent' ||
      q.label.length > 400 ||
      /[@:/\d]|consent|agree|authoriz|eligib|sponsor|visa|legal|certif|human|robot|automat|verification|captcha|ignore|instruction|prompt|password|salary|equal opportunity|diversity|privacy|demograph|religio|medical|health|age\b|nationality/i.test(
        q.label,
      )
    )
      continue;
    const tokens = q.label.toLowerCase().match(/[a-z]+/g) ?? [];
    const excluded = new Set(
      context.flatMap((e) => e.company?.toLowerCase().match(/[a-z]+/g) ?? []),
    );
    const safe = tokens.filter((w) => words.has(w) && !excluded.has(w));
    if (
      safe.length < 4 ||
      safe.length < tokens.length * 0.75 ||
      !safe.some((w) => /^(example|describe|share|tell|how|what|give|provide)/.test(w))
    )
      continue;
    const candidates = new Map();
    for (const topic of topics) {
      const answer = reusableExperience(q, context, topic);
      if (answer) candidates.set(topic, answer);
    }
    if (candidates.size)
      batch.push({
        candidates,
        input: { id: batch.length, question: safe.join(' '), topics: [...candidates.keys()] },
      });
  }
  return batch;
}

export function resolveMuse(batch, reply) {
  if (!Array.isArray(reply) || reply.length !== batch.length)
    throw Error('Invalid classification count');
  const selected = [];
  for (const [i, item] of reply.entries()) {
    if (
      item?.id !== i ||
      Object.keys(item).length !== 3 ||
      typeof item.evidence !== 'string' ||
      typeof item.topic !== 'string'
    )
      throw Error('Invalid classification');
    if (item.topic === 'skip' && item.evidence === '') continue;
    const answer = batch[i].candidates.get(item.topic);
    if (
      !answer ||
      !/^[a-z]+(?: [a-z]+)+$/.test(item.evidence) ||
      !(' ' + batch[i].input.question + ' ').includes(' ' + item.evidence + ' ')
    )
      throw Error('Unsupported classification');
    selected.push(answer);
  }
  return selected;
}
