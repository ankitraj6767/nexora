import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, isValidElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import en from '@/i18n/messages/en.json';
import hi from '@/i18n/messages/hi.json';
import { createTranslator } from '@/i18n/translate';
import * as communityRules from '@/lib/communities';
import { memberQuarantineNotice } from '@/lib/community-quarantine-notice';
import { communityReportOwner } from '@/lib/community-report-scope';
import { announcementSelection } from '@/lib/community-announcement-receipt';
import { exactLiveCommunityPost, visiblePinIds } from '@/lib/community-pin-receipt';
import { absoluteTime, relativeTime } from '@/lib/format';
import { ApiError } from '@/lib/api';
import { readViewerMetadata } from '@/lib/viewer-metadata';
import type { CommunityView } from '@/lib/types';

type Page = typeof import('./page').default;
const id = '11111111-1111-4111-8111-111111111111';
const slug = 'fixture-club';
const author = '22222222-2222-4222-8222-222222222222';
const before = '2026-11-01T01:00:00.000Z';
const current = '/api/v1/communities/by-slug/' + slug;
const root = '/api/v1/communities/' + id;
const posts = '/api/v1/posts/community/' + id;
const legacyPosts = posts + '?limit=20';
const signedPosts = posts + '/page?limit=20';
const envelope = (items: unknown[], nextCursor: string | null = null) => ({
  items,
  nextCursor,
  totalCount: null,
  empty: items.length === 0,
});
const publishedAt = '2026-11-01T00:30:00.000Z';
const base = {
  id,
  slug,
  name: 'Synthetic Club',
  visibility: 'PUBLIC',
  ownerId: '33333333-3333-4333-8333-333333333333',
  memberCount: 2,
  postCount: 0,
  approvalRequired: false,
  postApprovalRequired: false,
  memberInviteEnabled: false,
  viewerRequestPending: false,
  viewerBanned: false,
  canRead: true,
  quarantined: false,
  createdAt: publishedAt,
} satisfies CommunityView;
const note = {
  id: '44444444-4444-4444-8444-444444444444',
  communityId: id,
  pendingApproval: false,
  audience: 'PUBLIC',
  body: 'Synthetic timeline post',
  createdAt: publishedAt,
  state: 'PUBLISHED',
};
const pin = { ...note, id: '55555555-5555-4555-8555-555555555555', body: 'Synthetic existing pin' };

const { outputText } = ts.transpileModule(
  readFileSync(new URL('./page.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'page.tsx',
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  },
);
const load = compileFunction(outputText, ['exports', 'require']) as (
  exports: { default: Page },
  require: (scope: string) => unknown,
) => void;

function findComposerKey(node: ReactNode): string | null {
  if (Array.isArray(node)) {
    for (const child of node as ReactNode[]) {
      const key = findComposerKey(child);
      if (key !== null) return key;
    }
  }
  if (!isValidElement<{ children?: ReactNode }>(node)) return null;
  if (node.type === Composer) return node.key;
  return findComposerKey(node.props.children);
}

function Composer() {
  return createElement('textarea', { id: 'fixture-composer' });
}

function fixture({
  locale = 'en',
  isMember = false,
  cursor,
  fail = false,
  denied = false,
  unreadable = false,
  hasPin = false,
  hasPosts = false,
  signedCursor,
  receipt,
  next = null,
  pinAsPost = false,
  failureStatus,
}: {
  locale?: 'en' | 'hi';
  isMember?: boolean;
  cursor?: string | string[];
  signedCursor?: string | string[];
  receipt?: unknown;
  next?: string | null;
  pinAsPost?: boolean;
  failureStatus?: number;
  fail?: boolean;
  denied?: boolean;
  unreadable?: boolean;
  hasPin?: boolean;
  hasPosts?: boolean;
}) {
  const notFound = vi.fn((): never => {
    throw new Error('Synthetic not found');
  });
  const requestedPosts =
    cursor !== undefined
      ? legacyPosts + '&before=' + encodeURIComponent(String(cursor))
      : signedPosts +
        (signedCursor !== undefined ? '&cursor=' + encodeURIComponent(String(signedCursor)) : '');
  const api = vi.fn((endpoint: string, _options?: { anonymous?: boolean }): Promise<unknown> => {
    if (endpoint === current) {
      if (denied) return Promise.reject(new ApiError(404, undefined, 'Synthetic private refusal'));
      return Promise.resolve({
        ...base,
        ...(isMember ? { viewerRole: 'MEMBER' } : {}),
        ...(unreadable ? { canRead: false, visibility: 'RESTRICTED' } : {}),
      });
    }
    if (endpoint === requestedPosts) {
      if (failureStatus)
        return Promise.reject(
          new ApiError(
            failureStatus,
            failureStatus === 400
              ? { error: { code: 'INVALID_CURSOR', message: 'Synthetic invalid cursor' } }
              : undefined,
            'Synthetic native failure',
          ),
        );
      if (fail) return Promise.reject(new Error('Synthetic section temporarily unavailable'));
      const rows = pinAsPost ? [pin] : hasPosts ? [note] : [];
      return Promise.resolve(
        receipt !== undefined ? receipt : cursor !== undefined ? rows : envelope(rows, next),
      );
    }
    if (endpoint === root + '/pins') return Promise.resolve(hasPin ? [pin] : []);
    if (endpoint === root + '/members?limit=8') return Promise.resolve({ items: [] });
    if (endpoint === '/api/v1/meta/config') return Promise.resolve(null);
    if ([root + '/rules', root + '/events', root + '/announcements?limit=20'].includes(endpoint)) {
      return Promise.resolve([]);
    }
    throw new Error('Unexpected synthetic community read');
  });
  const t = createTranslator(locale, locale === 'en' ? en : hi);
  const inert = () => null;
  const passThrough = ({ children }: { children: ReactNode }) =>
    createElement(Fragment, null, children);
  const reportReasons = vi.fn(() => Promise.resolve([{ reason: 'SPAM', isCatchAll: false }]));
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': {
      default: ({ children, ...props }: { children: ReactNode }) =>
        createElement('a', props, children),
    },
    'next/navigation': { notFound },
    '@/lib/api': { api, ApiError },
    '@/lib/format': { absoluteTime, relativeTime },
    '@nexora/design-tokens': { brand: { name: 'Synthetic Brand' } },
    '@/lib/viewer': {
      getViewer: () =>
        Promise.resolve(
          isMember || unreadable
            ? { kind: 'signed-in', me: { userId: author, isSelf: true } }
            : { kind: 'anonymous' },
        ),
    },
    '@/lib/viewer-metadata': { readViewerMetadata },
    '@/lib/seo': { absoluteUrl: (p: string) => 'https://fixture.invalid' + p },
    '@/i18n/server': { getT: () => Promise.resolve(t) },
    '@/app/JsonLd': { JsonLd: inert },
    '@/lib/communities': communityRules,
    '@/lib/community-quarantine-notice': { memberQuarantineNotice },
    './CommunityQuarantineNotice': { CommunityQuarantineNotice: inert },
    '@/lib/community-report-scope': { communityReportOwner },
    '@/app/(app)/ReportDialog': { ReportDialog: inert },
    '@/app/(app)/report-actions': { reportReasons },
    '@/lib/community-announcement-receipt': { announcementSelection },
    './AnnouncementScope': { CommunityAnnouncementScope: passThrough },
    '@/app/(app)/Avatar': { Avatar: inert },
    '@/app/(app)/PostCard': {
      PostCard: ({ post }: { post: typeof note }) => createElement('p', {}, post.body),
    },
    '@/app/(app)/feed/RetryFeedButton': {
      RetryFeedButton: ({ label }: { label: string }) =>
        createElement('button', { type: 'button', 'data-fixture-refresh': true }, label),
    },
    './MembershipButton': { MembershipButton: inert },
    './CommunityInvitePicker': { CommunityInvitePicker: inert },
    './CommunityComposer': { CommunityComposer: Composer },
    './AnnouncementComposer': { AnnouncementComposer: inert },
    './AnnouncementActions': { AnnouncementActions: inert },
    '@/app/(app)/events/EventCard': { EventCard: inert },
    './PinButton': { PinButton: inert },
    './CommunityPinScope': { CommunityPinScope: passThrough },
    '@/lib/community-pin-receipt': { exactLiveCommunityPost, visiblePinIds },
    './RemovePostButton': { RemovePostButton: inert },
  };
  const page = {} as { default: Page };
  load(page, (scope) => {
    if (!(scope in deps)) throw new Error('Unexpected synthetic community dependency ' + scope);
    return deps[scope];
  });
  return {
    t,
    api,
    requestedPosts,
    notFound,
    reportReasons,
    async render() {
      const result = await page.default({
        params: Promise.resolve({ slug }),
        searchParams: Promise.resolve({ before: cursor, communityCursor: signedCursor }),
      });
      return { html: renderToStaticMarkup(result), composerKey: findComposerKey(result) };
    },
  };
}

it.each(['en', 'hi'] as const)(
  'offers an explicit in-place retry on the selected older community page in %s',
  async (locale) => {
    const f = fixture({ locale, cursor: before, fail: true, isMember: true });
    const failed = await f.render();
    expect(failed.html).toContain(f.t('communities.page.postsError'));
    expect(failed.html.split('data-fixture-refresh="true"')).toHaveLength(2);
    expect(failed.html).toContain(`>${f.t('common.retry')}</button>`);
    expect(failed.html).not.toContain(f.t('communities.page.noPosts'));
    expect(failed.html).not.toContain('Synthetic existing pin');
    const recovered = fixture({ locale, cursor: before, hasPosts: true, isMember: true });
    const ready = await recovered.render();
    expect(ready.html).toContain('Synthetic timeline post');
    expect(ready.html).not.toContain('data-fixture-refresh');
    expect(failed.composerKey).toBe(`${author}:${id}:${before}`);
    expect(ready.composerKey).toBe(failed.composerKey);
    for (const phase of [f, recovered]) {
      expect(phase.api.mock.calls).toContainEqual([phase.requestedPosts, { anonymous: false }]);
      expect(phase.api.mock.calls.filter(([path]) => path.startsWith(posts))).toHaveLength(1);
    }
  },
);

it('keeps authorized pinned content during a newest public timeline failure', async () => {
  const f = fixture({ fail: true, hasPin: true });
  const { html, composerKey } = await f.render();
  expect(html).toContain('Synthetic existing pin');
  expect(html.split('data-fixture-refresh="true"')).toHaveLength(2);
  expect(composerKey).toBeNull();
  expect(f.api.mock.calls).toContainEqual([
    f.requestedPosts,
    { anonymous: true, expectedStatus: 200, noRetry: true, rejectRedirect: true },
  ]);
  expect(f.api.mock.calls.filter(([path]) => path.includes('/members'))).toHaveLength(0);
  expect(f.reportReasons).not.toHaveBeenCalled();
});

it('does not turn an empty or restricted feed into a retryable failure', async () => {
  const empty = fixture({});
  const emptyResult = await empty.render();
  expect(emptyResult.html).toContain(empty.t('communities.page.noPosts'));
  expect(emptyResult.html).not.toContain('data-fixture-refresh');
  const unavailable = fixture({ unreadable: true });
  const restrictedResult = await unavailable.render();
  expect(restrictedResult.html).toContain(unavailable.t('communities.page.membersOnly'));
  expect(restrictedResult.html).not.toContain('data-fixture-refresh');
  expect(unavailable.api.mock.calls.some(([path]) => path === unavailable.requestedPosts)).toBe(
    false,
  );
});

it('keeps exact denied communities absent without probing their timeline', async () => {
  const f = fixture({ denied: true, cursor: before });
  await expect(f.render()).rejects.toThrow('Synthetic not found');
  expect(f.reportReasons).not.toHaveBeenCalled();
  expect(f.notFound).toHaveBeenCalledOnce();
  expect(f.api.mock.calls).toEqual([[current, { anonymous: true }]]);
});

it('fresh authorized community detail reads the native signed timeline', async () => {
  const f = fixture({ hasPosts: true, isMember: true });
  await f.render();
  expect(f.api.mock.calls).toContainEqual([
    signedPosts,
    { anonymous: false, expectedStatus: 200, noRetry: true, rejectRedirect: true },
  ]);
});

const signedOptions = (anonymous: boolean) => ({
  anonymous,
  expectedStatus: 200,
  noRetry: true,
  rejectRedirect: true,
});
it('a short signed page has a native continuation even when its only row is already rendered as a pin', async () => {
  const next = 'opaque+/?pin=';
  const f = fixture({ hasPin: true, pinAsPost: true, next });
  const { html } = await f.render();
  expect(html.match(/Synthetic existing pin/g)).toHaveLength(1);
  expect(html).toContain(
    `href="/c/${slug}?communityCursor=${encodeURIComponent(next)}#posts-heading"`,
  );
  expect(html).not.toContain(f.t('communities.page.noPosts'));
  expect(html).not.toContain(f.t('common.endOfList'));
  expect(f.api.mock.calls.filter(([path]) => path.startsWith(posts))).toEqual([
    [signedPosts, signedOptions(true)],
  ]);
});
it('older signed page containing only a deduplicated pin retains its actual continuation and newest review', async () => {
  const f = fixture({
    signedCursor: 'current+/?',
    hasPin: true,
    pinAsPost: true,
    next: 'further+/?',
  });
  const { html } = await f.render();
  expect(html).toContain(f.t('communities.page.timelinePageEmpty'));
  expect(html).not.toContain('Synthetic existing pin');
  expect(html).not.toContain(f.t('communities.page.noPosts'));
  expect(html).toContain(`href="/c/${slug}?communityCursor=further%2B%2F%3F#posts-heading"`);
  expect(html).toContain(`href="/c/${slug}#posts-heading"`);
  expect(f.api.mock.calls.filter(([path]) => path.startsWith(posts))).toEqual([
    [signedPosts + '&cursor=current%2B%2F%3F', signedOptions(true)],
  ]);
});
it('native signed older terminal empty shows current page empty not no posts yet and no next', async () => {
  const f = fixture({ signedCursor: 'current' });
  const { html } = await f.render();
  expect(html).toContain(f.t('communities.page.timelinePageEmpty'));
  expect(html).toContain(f.t('common.endOfList'));
  expect(html).toContain(f.t('communities.page.timelineLatest'));
  expect(html).not.toContain(f.t('common.showOlder'));
  expect(html).not.toContain(f.t('communities.page.noPosts'));
});
it.each([
  { cursor: before, signedCursor: 'mixed' },
  { signedCursor: ['a', 'b'] },
  { signedCursor: '' },
  { signedCursor: ' ' },
  { cursor: ['one', 'two'] },
  { cursor: 'invalid' },
])(
  'local invalid selected timeline %j never reads posts and only offers native first review',
  async (params) => {
    const f = fixture({ ...params, isMember: true });
    const { html, composerKey } = await f.render();
    expect(f.api.mock.calls.filter(([path]) => path.startsWith(posts))).toHaveLength(0);
    expect(html).toContain(f.t('communities.page.timelineCursorInvalid'));
    expect(html).toContain(f.t('communities.page.timelineLatest'));
    expect(html).toContain(`href="/c/${slug}#posts-heading"`);
    expect(html).not.toContain('data-fixture-refresh');
    expect(html).not.toContain(f.t('communities.page.noPosts'));
    expect(composerKey).toBe(`${author}:${id}:invalid`);
  },
);
it.each(['en', 'hi'] as const)(
  'native expired cursor shows explicit fresh latest %s, never reads legacy',
  async (locale) => {
    const f = fixture({ locale, signedCursor: 'expired+/?', failureStatus: 400, isMember: true });
    const { html, composerKey } = await f.render();
    expect(html).toContain(f.t('communities.page.timelineCursorInvalid'));
    expect(html).toContain(f.t('communities.page.timelineLatest'));
    expect(html).not.toContain('data-fixture-refresh');
    expect(composerKey).toBe(`${author}:${id}:cursor:expired+/?`);
    expect(f.api.mock.calls.filter(([path]) => path.startsWith(posts))).toEqual([
      [signedPosts + '&cursor=expired%2B%2F%3F', signedOptions(false)],
    ]);
  },
);
it.each([429, 503, 404])(
  'native signed %i retry same position, no fallback or composer key loss',
  async (failureStatus) => {
    const selected = 'current+/?';
    const f = fixture({ signedCursor: selected, failureStatus, isMember: true });
    const failed = await f.render();
    const recovered = await fixture({
      signedCursor: selected,
      hasPosts: true,
      isMember: true,
    }).render();
    expect(failed.html).toContain(f.t('communities.page.postsError'));
    expect(failed.html).toContain('data-fixture-refresh="true"');
    expect(failed.html).not.toContain(f.t('communities.page.noPosts'));
    expect(failed.composerKey).toBe(`${author}:${id}:cursor:${selected}`);
    expect(recovered.composerKey).toBe(failed.composerKey);
    expect(recovered.html).toContain(note.body);
    expect(f.api.mock.calls.filter(([path]) => path.startsWith(posts))).toEqual([
      [signedPosts + '&cursor=current%2B%2F%3F', signedOptions(false)],
    ]);
  },
);
it.each([
  { receipt: [note] },
  { receipt: envelope([], 'nonempty-cursor') },
  { receipt: { ...envelope([note]), empty: true } },
  { receipt: { ...envelope([note]), totalCount: 9 } },
  { receipt: envelope([note], 'current') },
  { receipt: envelope([note, note]) },
  { receipt: envelope([{ ...note, communityId: author }]) },
  { receipt: envelope([{ ...note, state: 'PENDING_APPROVAL' }]) },
  { receipt: envelope([{ ...note, audience: 'FRIENDS' }]) },
  { receipt: envelope([{ ...note, createdAt: '2026-11-01T00:30:00.123456001Z' }]) },
  { receipt: envelope([note, pin]) },
])('malformed native receipt %j never renders partial rows or a fake end', async ({ receipt }) => {
  const f = fixture({ signedCursor: 'current', receipt });
  const { html } = await f.render();
  expect(html).toContain(f.t('communities.page.postsError'));
  expect(html).not.toContain(note.body);
  expect(html).not.toContain(pin.body);
  expect(html).not.toContain(f.t('common.endOfList'));
  expect(html).not.toContain(f.t('common.showOlder'));
  expect(f.api.mock.calls.filter(([path]) => path.startsWith(posts))).toEqual([
    [signedPosts + '&cursor=current', signedOptions(true)],
  ]);
});
it('signed member timeline preserves distinct visible post order across microseconds and authorized non-public audience', async () => {
  const newer = { ...note, createdAt: '2026-11-01T00:30:00.123456Z', audience: 'FRIENDS' };
  const older = { ...pin, createdAt: '2026-11-01T00:30:00.123455Z' };
  const f = fixture({ isMember: true, receipt: envelope([newer, older], 'next') });
  const { html } = await f.render();
  expect(html.indexOf(newer.body)).toBeGreaterThan(-1);
  expect(html.indexOf(newer.body)).toBeLessThan(html.indexOf(older.body));
  expect(html).toContain(`href="/c/${slug}?communityCursor=next#posts-heading"`);
});
it('signed current cursor is not probed for a shell that does not admit content', async () => {
  const f = fixture({ unreadable: true, signedCursor: 'current' });
  const { html } = await f.render();
  expect(html).toContain(f.t('communities.page.membersOnly'));
  expect(f.api.mock.calls.filter(([path]) => path.startsWith(posts))).toHaveLength(0);
  expect(html).not.toContain(f.t('communities.page.timelineCursorInvalid'));
});
