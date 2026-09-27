// Feed read (70 % of the S-profile mix) and post detail (10 %).
//
// GET /api/v1/feed?limit=20 is the home feed; `before` is its cursor (the response's nextCursor).
// One read in eight also opens a post, which is the 10/80 post-detail share of this scenario.
import { buildOptions } from '../lib/profiles.js';
import { commonSetup } from '../lib/setup.js';
import { api, json, pick, think } from '../lib/http.js';
import { seedPostIds } from '../lib/accounts.js';

const seeds = seedPostIds();

export function feed() {
  const res = api('GET', '/api/v1/feed?limit=20', null, { name: 'feed.home', expect: 200 });
  const page = json(res);
  const items = (page && page.items) || [];

  // Half the time scroll one page, like a person does.
  if (page && page.nextCursor && Math.random() < 0.5) {
    think();
    api('GET', `/api/v1/feed?limit=20&before=${encodeURIComponent(page.nextCursor)}`, null, {
      name: 'feed.home.next',
      expect: 200,
    });
  }

  if (Math.random() < 1 / 8) {
    const fromFeed = pick(items);
    const postId = (fromFeed && fromFeed.id) || pick(seeds);
    if (postId) {
      think();
      api('GET', `/api/v1/posts/${postId}`, null, { name: 'post.detail', expect: 200 });
    }
  }
  think();
}

export const options = buildOptions(['feed']);
export const setup = commonSetup;
export default feed;
