// Entry script: every scenario at once, in the TEST_STRATEGY.md mix.
//
//   k6 run tests/load/nexora.js                                   # smoke profile, all scenarios
//   LOAD_PROFILE=s1 k6 run tests/load/nexora.js                   # S1 shape (needs a real target)
//   LOAD_SCENARIOS=feed,realtime k6 run tests/load/nexora.js      # a subset
//
// Each scenario is also runnable on its own from tests/load/scenarios/<name>.js.
import { buildOptions, ALL_SCENARIOS } from './lib/profiles.js';
import { commonSetup } from './lib/setup.js';

export { feed } from './scenarios/feed.js';
export { posts } from './scenarios/posts.js';
export { reactions } from './scenarios/reactions.js';
export { comments } from './scenarios/comments.js';
export { messaging } from './scenarios/messaging.js';
export { realtime } from './scenarios/realtime.js';

export const options = buildOptions(ALL_SCENARIOS);
export const setup = commonSetup;
