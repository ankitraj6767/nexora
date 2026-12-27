import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import type { Metadata } from 'next';
import ts from 'typescript';
import { beforeEach, expect, it, vi } from 'vitest';
import { brand } from '@nexora/design-tokens';
import en from '@/i18n/messages/en.json';
import { createTranslator } from '@/i18n/translate';
import * as seo from './seo';
import * as events from './events';
import { ApiError } from './api';
import { getViewer } from './viewer';
import { readViewerMetadata } from './viewer-metadata';
import type { ProfileView } from './types';

vi.mock('./viewer', () => ({ getViewer: vi.fn() }));
const viewer = { kind: 'signed-in' as const, me: { userId: 'synthetic-viewer' } as ProfileView };
const id = '0191bedb-95c0-7000-8000-000000000007';
const marker = 'Metadata public marker';
const privateCopy = 'Only authorized private description';
const description = 'Public description witness';
const joining = 'https://meet.example.test/private-joining-link';
type RouteFixture = {
  name: string;
  path: string;
  params: Record<string, string>;
  endpoint: string;
  publicRecord: Record<string, unknown>;
  privateRecord: Record<string, unknown>;
  canonical: string;
};
const routes: RouteFixture[] = [
  {
    name: 'event',
    path: '../app/(public)/e/[eventId]/page.tsx',
    params: { eventId: id },
    endpoint: '/api/v1/events/' + id,
    publicRecord: {
      id,
      title: marker,
      description,
      visibility: 'PUBLIC',
      state: 'SCHEDULED',
      startsAt: '2027-01-03T12:00:00Z',
      timezone: 'UTC',
      online: true,
      onlineUrl: joining,
    },
    privateRecord: {
      id,
      title: privateCopy,
      description: privateCopy,
      visibility: 'PRIVATE',
      state: 'SCHEDULED',
    },
    canonical: '/e/' + id,
  },
  {
    name: 'community',
    path: '../app/(public)/c/[slug]/page.tsx',
    params: { slug: 'fixture-club' },
    endpoint: '/api/v1/communities/by-slug/fixture-club',
    publicRecord: {
      id,
      slug: 'fixture-club',
      name: marker,
      description,
      visibility: 'PUBLIC',
      quarantined: false,
    },
    privateRecord: {
      id,
      slug: 'fixture-club',
      name: privateCopy,
      description: privateCopy,
      visibility: 'PRIVATE',
    },
    canonical: '/c/fixture-club',
  },
  {
    name: 'page',
    path: '../app/(public)/pages/[pageId]/page.tsx',
    params: { pageId: 'fixture-page' },
    endpoint: '/api/v1/pages/by-slug/fixture-page',
    publicRecord: {
      id,
      slug: 'fixture-page',
      name: marker,
      description,
      state: 'PUBLISHED',
      category: 'BUSINESS',
    },
    privateRecord: {
      id,
      slug: 'fixture-page',
      name: privateCopy,
      description: privateCopy,
      state: 'DRAFT',
    },
    canonical: '/pages/' + id,
  },
];
const renderOnly = new Set([
  'next/link',
  'next/navigation',
  '@/lib/format',
  '@/lib/communities',
  '@/app/JsonLd',
  '@/app/(app)/Avatar',
  '@/app/(app)/PostCard',
  '@/app/(app)/feed/RetryFeedButton',
  './MembershipButton',
  './CommunityInvitePicker',
  './CommunityComposer',
  '@/lib/community-quarantine-notice',
  './CommunityQuarantineNotice',
  '@/lib/community-report-scope',
  '@/app/(app)/ReportDialog',
  '@/app/(app)/report-actions',
  '@/lib/community-announcement-receipt',
  './AnnouncementScope',
  './AnnouncementComposer',
  './AnnouncementActions',
  '@/app/(app)/events/EventCard',
  './PinButton',
  './CommunityPinScope',
  '@/lib/community-pin-receipt',
  './RemovePostButton',
  '@/lib/event-calendar',
  './RsvpControls',
  './HostControls',
  './InvitePanel',
  './CohostButton',
  '@/lib/people',
  './EventDiscussion',
  './discussion-config',
  '@/lib/event-discussion-receipt',
  '@/lib/event-list-position',
  '@/app/(app)/pages/FollowPageButton',
  '@/lib/page-contact',
  '@/lib/page-timeline',
  './PageTimelineRetry',
]);
type MetadataRoute = {
  generateMetadata: (input: { params: Promise<Record<string, string>> }) => Promise<Metadata>;
};
function fixture(route: (typeof routes)[number]) {
  const output = ts.transpileModule(readFileSync(new URL(route.path, import.meta.url), 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
  const read = vi.fn<(endpoint: string, options: { anonymous: boolean }) => Promise<unknown>>();
  const exports = {} as MetadataRoute;
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    '@nexora/design-tokens': { brand },
    '@/lib/api': { api: read, ApiError },
    '@/lib/viewer': { getViewer },
    '@/lib/viewer-metadata': { readViewerMetadata },
    '@/lib/seo': seo,
    '@/lib/events': events,
    '@/i18n/server': { getT: () => Promise.resolve(createTranslator('en', en)) },
  };
  const load = compileFunction(output, ['exports', 'require']) as (
    target: MetadataRoute,
    require: (name: string) => unknown,
  ) => void;
  load(exports, (name) => {
    if (name in deps) return deps[name];
    if (renderOnly.has(name)) return {};
    throw new Error('Unexpected metadata fixture dependency ' + name);
  });
  return {
    read,
    render: () => exports.generateMetadata({ params: Promise.resolve(route.params) }),
  };
}
beforeEach(() => vi.resetAllMocks());

for (const route of routes) {
  it(
    route.name + ' denies metadata to a signed-in blocked viewer without an anonymous retry',
    async () => {
      vi.mocked(getViewer).mockResolvedValueOnce(viewer);
      const f = fixture(route);
      f.read
        .mockRejectedValueOnce(new ApiError(404, undefined, 'Not found'))
        .mockResolvedValueOnce(route.publicRecord);
      const result = await f.render();
      expect(result.robots).toEqual(seo.NOINDEX);
      expect(result.description).toBeUndefined();
      expect(result.openGraph).toBeUndefined();
      expect(result.twitter).toBeUndefined();
      expect(JSON.stringify(result)).not.toContain(marker);
      expect(f.read).toHaveBeenCalledExactlyOnceWith(route.endpoint, { anonymous: false });
    },
  );
  it(route.name + ' retains exact public SEO for a genuine signed-out reader', async () => {
    vi.mocked(getViewer).mockResolvedValueOnce({ kind: 'anonymous' });
    const f = fixture(route);
    f.read.mockResolvedValueOnce(route.publicRecord);
    const result = await f.render();
    expect(result.title).toContain(marker);
    expect(result.description).toContain(description);
    expect(result.alternates?.canonical).toBe(route.canonical);
    expect(JSON.stringify(result.openGraph)).toContain(description);
    expect(JSON.stringify(result.twitter)).toContain(description);
    expect(JSON.stringify(result)).not.toContain(joining);
    expect(f.read).toHaveBeenCalledExactlyOnceWith(route.endpoint, { anonymous: true });
  });
  it(
    route.name +
      ' publishes only its same authorized anonymous projection, not private or changed identity copy',
    async () => {
      const f = fixture(route);
      vi.mocked(getViewer).mockResolvedValueOnce(viewer);
      f.read.mockResolvedValueOnce(route.privateRecord).mockResolvedValueOnce(route.publicRecord);
      const allowed = await f.render();
      expect(allowed.description).toContain(description);
      expect(JSON.stringify(allowed)).not.toContain(privateCopy);
      expect(f.read.mock.calls).toEqual([
        [route.endpoint, { anonymous: false }],
        [route.endpoint, { anonymous: true }],
      ]);
      vi.mocked(getViewer).mockResolvedValueOnce(viewer);
      f.read
        .mockReset()
        .mockResolvedValueOnce(route.privateRecord)
        .mockResolvedValueOnce({ ...route.publicRecord, id: 'other' });
      const changed = await f.render();
      expect(changed.robots).toEqual(seo.NOINDEX);
      expect(changed.description).toBeUndefined();
    },
  );
  it(
    route.name + ' emits neutral noindex on uncertain session or unavailable anonymous projection',
    async () => {
      const f = fixture(route);
      vi.mocked(getViewer).mockResolvedValueOnce({ kind: 'expired' });
      expect((await f.render()).robots).toEqual(seo.NOINDEX);
      expect(f.read).not.toHaveBeenCalled();
      vi.mocked(getViewer).mockResolvedValueOnce(viewer);
      f.read
        .mockResolvedValueOnce(route.privateRecord)
        .mockRejectedValueOnce(new ApiError(404, undefined, 'Not found'));
      const result = await f.render();
      expect(result.robots).toEqual(seo.NOINDEX);
      expect(JSON.stringify(result)).not.toContain(privateCopy);
    },
  );
}
