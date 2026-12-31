import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import * as gallery from './gallery';
import { collapsesAsBlocked } from '@/lib/blocked-messages';

type Page = typeof import('./page').default;
const id = '11111111-1111-4111-8111-111111111111';
const owner = '22222222-2222-4222-8222-222222222222';
const other = '33333333-3333-4333-8333-333333333333';
const rowId = '44444444-4444-4444-8444-444444444444';
const mediaA = { id: '55555555-5555-4555-8555-555555555555', kind: 'IMAGE', status: 'READY' };
const mediaB = { id: '66666666-6666-4666-8666-666666666666', kind: 'VIDEO', status: 'PROCESSING' };
const row = {
  id: rowId,
  conversationId: id,
  senderId: other,
  kind: 'IMAGE',
  deletedForEveryone: false,
  fromBlockedAccount: false,
  sentAt: '2026-12-01T00:00:00Z',
  media: [mediaA],
  attachments: [mediaA, mediaB],
  body: 'do not render body',
  replyPreview: { media: [{ id: 'never use' }] },
};
const group = { id, type: 'GROUP', participants: [{ userId: owner, left: false }] };
const cursor = 'opaque +/?=漢';
const next = 'next +?';
const envelope = (items: unknown[], nextCursor: string | null = null) => ({
  items,
  nextCursor,
  totalCount: null,
  empty: items.length === 0,
});
const exact = { expectedStatus: 200, cache: 'no-store', noRetry: true, rejectRedirect: true };
class FixtureApiError extends Error {
  constructor(
    public status: number,
    public code: string,
  ) {
    super('private error detail');
  }
}
const { outputText } = ts.transpileModule(
  readFileSync(new URL('./page.tsx', import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } },
);
const load = compileFunction(outputText, ['exports', 'require']) as (
  out: { default: Page },
  req: (name: string) => unknown,
) => void;
async function render(
  options: {
    view?: unknown;
    viewer?: unknown;
    native?: unknown;
    cursor?: string | string[];
    target?: string;
  } = {},
) {
  const api = vi.fn((path: string) => {
    if (path === `/api/v1/conversations/${id}`) {
      if (options.view instanceof Error) return Promise.reject(options.view);
      return Promise.resolve(options.view ?? group);
    }
    if (options.native instanceof Error) return Promise.reject(options.native);
    return Promise.resolve(options.native ?? envelope([row]));
  });
  const getViewer = vi.fn(() =>
    Promise.resolve(options.viewer ?? { kind: 'signed-in', me: { userId: owner } }),
  );
  const media = vi.fn(({ media }: { media: unknown[] }) =>
    createElement('span', null, JSON.stringify(media)),
  );
  const blocked = vi.fn((_props: { children: ReactNode }) =>
    createElement('span', null, 'existing blocked gate'),
  );
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    '@/lib/api': { api, ApiError: FixtureApiError },
    '@/lib/viewer': { getViewer },
    '@/i18n/server': {
      getT: () => Promise.resolve((key: string) => key),
      getFormatLocale: () => Promise.resolve('en'),
    },
    '@/lib/seo': { NOINDEX: { index: false } },
    '@/lib/format': { absoluteTime: String },
    '@/lib/blocked-messages': { collapsesAsBlocked },
    '../../BlockedMessageGate': { BlockedMessageGate: blocked },
    '../../MessageMedia': { MessageMedia: media },
    './gallery': gallery,
  };
  const page = {} as { default: Page };
  load(page, (name) => {
    if (!(name in deps)) throw new Error('Unexpected gallery dependency ' + name);
    return deps[name];
  });
  const html = renderToStaticMarkup(
    await page.default({
      params: Promise.resolve({ conversationId: options.target ?? id }),
      searchParams: Promise.resolve({ cursor: options.cursor }),
    }),
  );
  return { html, api, getViewer, media, blocked };
}
const path = (at?: string) => {
  const q = new URLSearchParams({ limit: '30' });
  if (at !== undefined) q.set('cursor', at);
  return `/api/v1/conversations/${id}/media/page?${q}`;
};
it('reads exact current group then native gallery and passes ordered attachments only', async () => {
  const result = await render();
  expect(result.api.mock.calls).toEqual([
    [`/api/v1/conversations/${id}`, exact],
    [path(), exact],
  ]);
  expect(result.media.mock.calls[0]?.[0]).toEqual({ media: [mediaA, mediaB], own: false });
  expect(result.html).not.toContain(row.body);
  expect(result.html).not.toContain('never use');
  expect(result.html).not.toContain('messages.galleryEarlier');
});
it('renders blocked attachment through the existing gate without another viewer', async () => {
  const result = await render({ native: envelope([{ ...row, fromBlockedAccount: true }]) });
  expect(result.blocked).toHaveBeenCalledTimes(1);
  expect(result.blocked.mock.calls[0]?.[0]).toMatchObject({ messageId: rowId, isOwn: false });
  expect(result.media).not.toHaveBeenCalled();
  expect(result.html).toContain('existing blocked gate');
  expect(result.html).not.toContain(mediaA.id);
});
it('keeps an empty continuation and sends exact opaque cursor without automatically reading another page', async () => {
  const result = await render({ cursor, native: envelope([], next) });
  expect(result.api.mock.calls).toEqual([
    [`/api/v1/conversations/${id}`, exact],
    [path(cursor), exact],
  ]);
  expect(result.html).toContain('messages.galleryEmptyMore');
  expect(result.html).toContain(gallery.galleryHref(id, next));
  expect(result.html).toContain('messages.galleryFirst');
  expect(result.media).not.toHaveBeenCalled();
});
it('distinguishes a known terminal empty window', async () => {
  const result = await render({ native: envelope([]) });
  expect(result.html).toContain('messages.galleryEmpty');
  expect(result.html).not.toContain('messages.galleryEarlier');
});
it.each([{ bad: ['', 'next'] }, { bad: ['first', 'second'] }, { bad: '' }, { bad: '   ' }])(
  'invalid cursor refuses native media request %j',
  async ({ bad }) => {
    const result = await render({ cursor: bad });
    expect(result.api).toHaveBeenCalledTimes(1);
    expect(result.html).toContain('messages.galleryInvalidCursor');
    expect(result.html).toContain('messages.galleryFirst');
  },
);
it.each([
  { ...group, id: other },
  { ...group, type: 'DIRECT' },
  { ...group, participants: [{ userId: owner, left: true }] },
  { ...group, request: { incoming: true, state: 'PENDING' } },
  new FixtureApiError(404, 'CONVERSATION_NOT_FOUND'),
])('never reads gallery when current group cannot be verified', async (view) => {
  const result = await render({ view });
  expect(result.api).toHaveBeenCalledTimes(1);
  expect(result.html).toContain('messages.galleryUnavailable');
  expect(result.media).not.toHaveBeenCalled();
});
it('a capped group roster may omit the active viewer', async () => {
  const result = await render({
    view: { ...group, participants: [{ userId: other, left: false }] },
  });
  expect(result.media).toHaveBeenCalledTimes(1);
});
it('retired or unconfirmed viewer receives no private read', async () => {
  for (const viewer of [{ kind: 'expired' }, { kind: 'signed-in', me: { userId: '' } }]) {
    const result = await render({ viewer });
    expect(result.api).not.toHaveBeenCalled();
    expect(result.media).not.toHaveBeenCalled();
  }
});
it.each([400, 503, 429, 404])(
  'native error %s never renders stale media or auto retries',
  async (status) => {
    const result = await render({
      cursor,
      native: new FixtureApiError(status, status === 400 ? 'INVALID_CURSOR' : 'OTHER'),
    });
    expect(result.api).toHaveBeenCalledTimes(2);
    expect(result.media).not.toHaveBeenCalled();
    expect(result.html).not.toContain('private error detail');
    if (status === 400) expect(result.html).toContain('messages.galleryFirst');
    else if (status === 404) expect(result.html).not.toContain('common.retry');
    else expect(result.html).toContain(gallery.galleryHref(id, cursor));
  },
);
it.each([
  envelope([{ ...row, conversationId: other }]),
  envelope([row, row]),
  envelope([{ ...row, attachments: [], media: [mediaA] }]),
  envelope([{ ...row, deletedForEveryone: true }]),
  envelope([row], cursor),
  { items: [], totalCount: null, empty: true },
])('rejects inconsistent native page without fallback', async (native) => {
  const result = await render({ native, cursor });
  expect(result.api).toHaveBeenCalledTimes(2);
  expect(result.html).toContain('messages.galleryUnavailable');
  expect(result.media).not.toHaveBeenCalled();
});

it.each([
  { view: group, shown: true },
  { view: { ...group, type: 'DIRECT' }, shown: false },
  { view: { ...group, id: other }, shown: false },
  { view: { ...group, participants: [{ userId: owner, left: true }] }, shown: false },
])(
  'details entry links only the exact current active group and does not prefetch media',
  async ({ view, shown }) => {
    type Details = typeof import('../page').default;
    const output = ts.transpileModule(
      readFileSync(new URL('../page.tsx', import.meta.url), 'utf8'),
      {
        compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
      },
    ).outputText;
    const api = vi.fn((path: string) =>
      Promise.resolve(path === '/api/v1/users/me' ? { userId: owner } : view),
    );
    const empty = () => null;
    const deps: Record<string, unknown> = {
      'react/jsx-runtime': { Fragment, jsx, jsxs },
      'next/link': {
        default: ({ children }: { children: ReactNode }) => createElement('span', null, children),
      },
      'next/navigation': { notFound: vi.fn() },
      '@/lib/api': { api, ApiError: FixtureApiError },
      '@/lib/format': { absoluteTime: String, relativeTime: String },
      '@/lib/conversations': {
        conversationTitle: () => 'fixture',
        otherParticipants: () => [],
        participantName: () => 'fixture',
      },
      '../../../Avatar': { Avatar: empty },
      './GroupRename': { GroupRename: empty },
      './MemberActions': { MemberActions: empty },
      './AddMembers': { AddMembers: empty },
      './ConversationSettings': { ConversationSettings: empty },
      '@/i18n/server': { getT: () => Promise.resolve((key: string) => key) },
      './media/gallery': gallery,
    };
    const details = {} as { default: Details };
    (
      compileFunction(output, ['exports', 'require']) as (
        out: typeof details,
        req: (name: string) => unknown,
      ) => void
    )(details, (name) => {
      if (!(name in deps)) throw new Error('Unexpected details dependency ' + name);
      return deps[name];
    });
    const html = renderToStaticMarkup(
      await details.default({
        params: Promise.resolve({ conversationId: id }),
        searchParams: Promise.resolve({}),
      }),
    );
    expect(html.includes(`href="${gallery.galleryHref(id)}"`)).toBe(shown);
    expect(api.mock.calls).toEqual([[`/api/v1/conversations/${id}`], ['/api/v1/users/me']]);
  },
);
