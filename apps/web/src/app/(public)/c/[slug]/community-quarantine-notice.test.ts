import { createElement } from 'react';
import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { reportReasonLabel } from '@/lib/report-reason-label';
import { absoluteTime } from '@/lib/format';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { CommunityView } from '@/lib/types';
import type { Viewer } from '@/lib/viewer';
import { memberQuarantineNotice } from '@/lib/community-quarantine-notice';
import { createTranslator } from '@/i18n/translate';
import en from '@/i18n/messages/en.json';
// Transpile the actual server components for this VM fixture; workspace JSX is preserved for Next.
function load<T>(path: string, component: T): T {
  const code = ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { jsx, jsxs, Fragment },
    '@/lib/report-reason-label': { reportReasonLabel },
    '@/lib/format': { absoluteTime },
  };
  (
    compileFunction(code, ['exports', 'require']) as (
      mod: T,
      require: (key: string) => unknown,
    ) => void
  )(component, (key) => {
    if (!(key in deps)) throw Error('Unexpected notice fixture ' + key);
    return deps[key];
  });
  return component;
}
const { CommunityQuarantineNotice } = load(
  './CommunityQuarantineNotice.tsx',
  {} as typeof import('./CommunityQuarantineNotice'),
);
const { OwnerQuarantineNoticeCard } = load(
  '../../../(app)/settings/standing/OwnerQuarantineNoticeCard.tsx',
  {} as typeof import('@/app/(app)/settings/standing/OwnerQuarantineNoticeCard'),
);
const community: CommunityView = {
  id: '00000000-0000-4000-8000-000000000004',
  slug: 'fixture',
  name: 'Fixture',
  visibility: 'PUBLIC',
  ownerId: '00000000-0000-4000-8000-000000000005',
  memberCount: 1,
  postCount: 0,
  approvalRequired: false,
  postApprovalRequired: false,
  memberInviteEnabled: true,
  viewerRole: 'MEMBER',
  viewerRequestPending: false,
  viewerBanned: false,
  canRead: true,
  quarantined: true,
  createdAt: '2026-12-26T12:00:00Z',
  quarantineNotice: { reasonCode: 'SPAM', expiresAt: '2026-12-27T12:00:00.123456Z' },
};
const now = Date.parse('2026-12-27T01:00:00Z'),
  viewer: Viewer = {
    kind: 'signed-in',
    me: { userId: '00000000-0000-4000-8000-000000000006', isSelf: true },
  };
const t = createTranslator('en', en);
it.each(['MEMBER', 'MODERATOR', 'OWNER'] as const)(
  'active readable current %s gets only closed reason/expiry',
  (role) => {
    expect(memberQuarantineNotice({ ...community, viewerRole: role }, viewer, now)).toEqual(
      community.quarantineNotice,
    );
  },
);
it.each([
  { kind: 'anonymous' },
  { kind: 'expired' },
  { kind: 'signed-in', me: { ...viewer.me, isSelf: false } },
] as Viewer[])('anonymous/expired/malformed self does not receive member notice', (other) =>
  expect(memberQuarantineNotice(community, other, now)).toBeNull(),
);
it.each([
  { viewerRole: undefined },
  { viewerBanned: true },
  { canRead: false },
  { quarantined: false },
  { quarantineNotice: null },
  { quarantineNotice: { reasonCode: 'STAFF_PRIVATE_NOTE', expiresAt: '2026-12-27T12:00:00Z' } },
  { quarantineNotice: { reasonCode: 'SPAM', expiresAt: '2026-12-27T01:00:00Z' } },
  { quarantineNotice: { reasonCode: 'SPAM', expiresAt: '2026-02-30T12:00:00Z' } },
])('missing/denied/expired/unknown notice %j is never inferred', (patch) =>
  expect(memberQuarantineNotice({ ...community, ...patch }, viewer, now)).toBeNull(),
);
it('member card renders only localized public reason and expiry, and owner-only link is separate', () => {
  const safe = memberQuarantineNotice(community, viewer, now);
  if (!safe) throw new Error('Expected synthetic notice');
  const html = renderToStaticMarkup(
    createElement(CommunityQuarantineNotice, { notice: safe, owner: false, t }),
  );
  expect(html).toContain('Reason for the review: Spam');
  expect(html).toContain('Scheduled review end:');
  expect(html).not.toContain('/settings/standing');
  expect(html).not.toContain('owner remediation');
  const owner = renderToStaticMarkup(
    createElement(CommunityQuarantineNotice, { notice: safe, owner: true, t }),
  );
  expect(owner).toContain('href="/settings/standing"');
  expect(owner).not.toContain(community.id);
});
it('own notice card escapes only approved explanation/remediation and exact community reference, no invented appeal control', () => {
  const html = renderToStaticMarkup(
    createElement(OwnerQuarantineNoticeCard, {
      notice: {
        communityId: community.id,
        ownerExplanation: '<script>approved</script>',
        ownerRemediation: 'Approved steps',
      },
      t,
    }),
  );
  expect(html).toContain(community.id);
  expect(html).toContain('&lt;script&gt;approved&lt;/script&gt;');
  expect(html).toContain('Approved steps');
  expect(html).not.toContain('<script>');
  expect(html).not.toContain('<form');
});
