// Messaging send over REST (3 % of the S-profile mix).
//
// The provisioning step opened one direct conversation per account pair
// (POST /api/v1/conversations/direct {userId}, idempotent per pair), so the hot path here is only
// POST /api/v1/conversations/{id}/messages {body, clientId} -> 201. Each VU re-opens its conversation
// once, on its first iteration, to exercise the find-or-create path; every 4th iteration reads the
// history. Paced per VU under message.send (600 per hour per account). Opening is budgeted by
// conversation.create at 50 per day per account, which is why it is not repeated.
import { buildOptions, pacingFor } from '../lib/profiles.js';
import { commonSetup } from '../lib/setup.js';
import { api, json, pace } from '../lib/http.js';
import { account } from '../lib/accounts.js';
import exec from 'k6/execution';

export function messaging() {
  const started = Date.now();
  const a = account();
  let conversationId = a.conversationId;
  const iteration = exec.vu.iterationInScenario;

  if (!conversationId || iteration === 0) {
    const res = api(
      'POST',
      '/api/v1/conversations/direct',
      { userId: a.partnerUserId },
      {
        name: 'conversation.open-direct',
        expect: 200,
      },
    );
    const body = json(res);
    if (body && body.id) {
      conversationId = body.id;
      a.conversationId = conversationId;
    }
  }
  if (!conversationId) {
    pace(started, pacingFor('messaging'));
    return;
  }

  api(
    'POST',
    `/api/v1/conversations/${conversationId}/messages`,
    { body: `k6 load message it=${iteration}`, clientId: `k6-${exec.vu.idInTest}-${iteration}` },
    { name: 'message.send', expect: 201, idempotent: 'msg' },
  );
  if (iteration % 4 === 0) {
    api('GET', `/api/v1/conversations/${conversationId}/messages?limit=20`, null, {
      name: 'message.list',
      expect: 200,
    });
  }
  pace(started, pacingFor('messaging'));
}

export const options = buildOptions(['messaging']);
export const setup = commonSetup;
export default messaging;
