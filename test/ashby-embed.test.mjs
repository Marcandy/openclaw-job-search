import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyBoardIdentity } from '../lib/board-identity.mjs';
const board = {
  company: 'Example',
  platform: 'ashby',
  slug: 'example',
  employerDomain: 'example.com',
  identitySourceUrl: 'https://example.com/careers',
};
const verify = (url, attr = 'src', final = board.identitySourceUrl) =>
  verifyBoardIdentity(board, {
    fetcher: async () =>
      Object.defineProperty(new Response(`<script ${attr}="${url}"></script>`), 'url', {
        value: final,
      }),
  });
test('only an exact employer-hosted Ashby embed establishes tenant identity', async () => {
  const base = 'https://jobs.ashbyhq.com/example/embed';
  for (const attr of ['src', 'fs-consent-src'])
    assert.equal((await verify(base + '?version=2', attr)).slug, 'example');
  for (const url of [
    base + 'ded',
    base + '/other',
    base.replace('example', 'example2'),
    base.replace('https', 'http'),
    base.replace('jobs', 'user@jobs'),
    'https://other.example.com/?ref=' + base,
  ])
    await assert.rejects(verify(url), /exact ATS/);
  await assert.rejects(verify(base, 'src', 'https://other.com/jobs'), /left employer/);
});
