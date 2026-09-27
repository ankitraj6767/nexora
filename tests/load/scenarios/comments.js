// Comments (5 % of the S-profile mix).
//
// GET /api/v1/posts/{id}/comments then POST /api/v1/posts/{id}/comments {body} -> 201, with an
// Idempotency-Key. Paced per VU to stay under comment.create (60 per hour per account).
import { buildOptions, pacingFor } from '../lib/profiles.js';
import { commonSetup } from '../lib/setup.js';
import { api, pace, pick, think } from '../lib/http.js';
import { seedPostIds } from '../lib/accounts.js';
import exec from 'k6/execution';

const seeds = seedPostIds();

export function comments() {
  const started = Date.now();
  const postId = pick(seeds);
  if (!postId) throw new Error('No seed posts in the accounts file');
  api('GET', `/api/v1/posts/${postId}/comments?limit=20`, null, {
    name: 'comment.list',
    expect: 200,
  });
  think();
  api(
    'POST',
    `/api/v1/posts/${postId}/comments`,
    { body: `k6 load comment vu=${exec.vu.idInTest} it=${exec.vu.iterationInScenario}` },
    { name: 'comment.create', expect: 201, idempotent: 'comment' },
  );
  pace(started, pacingFor('comments'));
}

export const options = buildOptions(['comments']);
export const setup = commonSetup;
export default comments;
