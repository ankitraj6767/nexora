// Disposable candidate-only API fixture. No outbound I/O, secrets, or private records.
import { createServer } from 'node:http';

const postId = '0191bedb-95c0-7000-8000-000000000001';
const ownerId = '0191bedb-95c0-7000-8000-000000000002';
const readerId = '0191bedb-95c0-7000-8000-000000000003';
const root = '/api/v1/posts/' + postId;
const published = 'Published synthetic comment';
const held = 'Held synthetic comment';
const createdAt = '2026-12-14T08:00:00.000Z';
let failed = true;
let reads = [];
let nonRead = 0;

const profile = (kind) => ({
  userId: kind === 'owner' ? ownerId : readerId,
  handle: kind === 'owner' ? 'synthetic-owner' : 'synthetic-reader',
  displayName: kind === 'owner' ? 'Synthetic owner' : 'Synthetic reader',
  accountType: 'USER',
  privacy: 'PUBLIC',
  links: [],
});
const post = (own) => ({
  id: postId,
  authorId: ownerId,
  authorHandle: 'synthetic-owner',
  authorDisplayName: 'Synthetic owner',
  body: 'Fictional public post for comment recovery',
  audience: 'PUBLIC',
  kind: 'TEXT',
  replySettings: 'EVERYONE',
  allowReshare: true,
  entities: [],
  media: [],
  reactionCount: 0,
  shareCount: 0,
  commentCount: 1,
  canReply: false,
  isOwn: own,
  pendingApproval: false,
  createdAt,
});
const comment = (pending) => ({
  id: pending ? '0191bedb-95c0-7000-8000-000000000005' : '0191bedb-95c0-7000-8000-000000000004',
  postId,
  authorHandle: 'synthetic-reader',
  authorDisplayName: 'Synthetic reader',
  authorId: readerId,
  depth: 0,
  body: pending ? held : published,
  reactionCount: 0,
  replyCount: 0,
  canReply: false,
  canModerate: false,
  isOwn: false,
  pendingReview: pending,
  pinned: false,
  state: pending ? 'HELD' : 'PUBLISHED',
  replies: [],
  createdAt,
});

createServer((request, response) => {
  const url = new URL(request.url ?? '/', 'http://127.0.0.1:8212');
  const json = (status, body) => {
    response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    response.end(JSON.stringify(body));
  };
  if (url.pathname === '/fixture/health' && request.method === 'GET') return json(200, {});
  if (url.pathname === '/fixture/observations' && request.method === 'GET') {
    return json(200, { reads, nonRead });
  }
  if (url.pathname === '/fixture/fail' && request.method === 'POST') {
    failed = true;
    reads = [];
    nonRead = 0;
    return json(200, {});
  }
  if (url.pathname === '/fixture/recover' && request.method === 'POST') {
    failed = false;
    return json(200, {});
  }
  if (request.method !== 'GET') {
    nonRead++;
    return json(405, {});
  }
  // Stand-ins accepted only here; never store or include raw cookie/header values in traces.
  const auth = request.headers.authorization;
  const role = auth === 'Bearer fixture-owner' ? 'owner' : auth === 'Bearer fixture-reader' ? 'reader' : 'anonymous';
  if (url.pathname === root) return json(200, post(role === 'owner'));
  if (url.pathname === '/api/v1/users/me' && role !== 'anonymous') return json(200, profile(role));
  if (url.pathname === '/api/v1/users/me/preferences') return json(200, { locale: 'en' });
  if (url.pathname === '/api/v1/users/synthetic-owner') return json(200, profile('owner'));
  if (url.pathname === '/api/v1/notifications/unread-count') return json(200, { unread: 0 });
  if (url.pathname === '/api/v1/meta/reaction-types' || url.pathname === '/api/v1/meta/feelings' ||
      url.pathname === '/api/v1/reports/reasons') return json(200, []);

  if (url.pathname === root + '/comments') {
    const sort = url.searchParams.get('sort');
    reads.push({ role, kind: 'public', exactSort: sort === 'MOST_LIKED' && url.searchParams.get('limit') === '50' });
    return failed
      ? json(503, { error: { code: 'UNAVAILABLE', message: 'Synthetic list interruption' } })
      : json(200, [comment(false)]);
  }
  if (url.pathname === root + '/comments/held') {
    reads.push({ role, kind: 'held', exactSort: url.search === '' });
    if (role !== 'owner') return json(404, { error: { code: 'NOT_FOUND', message: 'Not found' } });
    return failed
      ? json(503, { error: { code: 'UNAVAILABLE', message: 'Synthetic held interruption' } })
      : json(200, [comment(true)]);
  }
  return json(404, { error: { code: 'NOT_FOUND', message: 'Not found' } });
}).listen(8212, '127.0.0.1');
