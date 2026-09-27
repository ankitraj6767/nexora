// Post creation (4 % of the S-profile mix).
//
// POST /api/v1/posts {body, audience} -> 201. Sent with an Idempotency-Key, as the client outbox does.
// Paced per VU to stay under the post.create budget (30 per hour per account).
import { buildOptions, pacingFor } from '../lib/profiles.js';
import { commonSetup } from '../lib/setup.js';
import { api, pace } from '../lib/http.js';
import exec from 'k6/execution';

export function posts() {
  const started = Date.now();
  api(
    'POST',
    '/api/v1/posts',
    {
      body: `k6 load post vu=${exec.vu.idInTest} it=${exec.vu.iterationInScenario} at ${new Date().toISOString()}`,
      audience: 'PUBLIC',
    },
    { name: 'post.create', expect: 201, idempotent: 'post' },
  );
  pace(started, pacingFor('posts'));
}

export const options = buildOptions(['posts']);
export const setup = commonSetup;
export default posts;
