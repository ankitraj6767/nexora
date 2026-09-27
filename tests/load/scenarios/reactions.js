// Reactions on posts (8 % of the S-profile mix).
//
// PUT /api/v1/reactions/POST/{postId} {reactionType} -> 200, idempotent by construction (no
// Idempotency-Key needed); DELETE removes it. Targets are the provisioned seed posts. Paced per VU to
// stay under reaction.write (300 per hour per account); both PUT and DELETE are writes.
import { buildOptions, pacingFor } from '../lib/profiles.js';
import { commonSetup } from '../lib/setup.js';
import { api, pace, pick } from '../lib/http.js';
import { seedPostIds } from '../lib/accounts.js';

// The configured set, from GET /api/v1/meta/reaction-types.
const TYPES = ['LIKE', 'LOVE', 'LAUGH', 'WOW', 'SAD', 'SUPPORT'];
const seeds = seedPostIds();

export function reactions() {
  const started = Date.now();
  const postId = pick(seeds);
  if (!postId) throw new Error('No seed posts in the accounts file');
  if (Math.random() < 0.2) {
    api('DELETE', `/api/v1/reactions/POST/${postId}`, null, {
      name: 'reaction.remove',
      expect: 200,
    });
  } else {
    api(
      'PUT',
      `/api/v1/reactions/POST/${postId}`,
      { reactionType: pick(TYPES) },
      {
        name: 'reaction.put',
        expect: 200,
      },
    );
  }
  pace(started, pacingFor('reactions'));
}

export const options = buildOptions(['reactions']);
export const setup = commonSetup;
export default reactions;
