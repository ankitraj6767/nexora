import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { readCommunityInviteCount } from './community-invite-count';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { createElement, type ReactNode } from 'react';
import { createTranslator } from '@/i18n/translate';
import en from '@/i18n/messages/en.json';

const output = ts.transpileModule(
  readFileSync(new URL('./CommunityInvitationLink.tsx', import.meta.url), 'utf8'),
  {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      esModuleInterop: true,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
const component = {} as typeof import('./CommunityInvitationLink');
const load = compileFunction(output, ['exports', 'require']) as (
  exports: typeof import('./CommunityInvitationLink'),
  require: (id: string) => unknown,
) => void;
load(component, (id) => {
  if (id === 'react/jsx-runtime') return { Fragment, jsx, jsxs };
  if (id === 'next/link')
    return function FixtureLink({
      children,
      prefetch: _prefetch,
      ...props
    }: {
      children: ReactNode;
      prefetch?: boolean;
      href: string;
    }) {
      return createElement('a', props, children);
    };
  throw new Error('Unexpected dependency ' + id);
});

vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
beforeEach(() => vi.resetAllMocks());
it.each([0, 2, 105])('preserves a real count %d', async (pending) => {
  vi.mocked(api).mockResolvedValueOnce({ pending });
  expect(await readCommunityInviteCount()).toBe(pending);
  expect(api).toHaveBeenCalledExactlyOnceWith('/api/v1/communities/invites/count', {
    expectedStatus: 200,
  });
});
it.each([null, {}, { pending: -1 }, { pending: 1.5 }, { pending: '2' }])(
  'does not invent a zero from unknown receipt %j',
  async (value) => {
    vi.mocked(api).mockResolvedValueOnce(value);
    expect(await readCommunityInviteCount()).toBeNull();
  },
);
it('keeps the authenticated invitation entry on an unavailable count or confirmed zero', async () => {
  vi.mocked(api).mockRejectedValueOnce(new ApiError(503, undefined, 'Unavailable'));
  const unknown = await readCommunityInviteCount();
  const t = createTranslator('en', en);
  const html = (pending: number | null) =>
    renderToStaticMarkup(createElement(component.CommunityInvitationLink, { pending, t }));
  expect(html(unknown)).toContain('href="/communities/invites"');
  expect(html(unknown)).toContain(en.communities.inviteCountUnavailable);
  expect(html(unknown)).not.toContain('0 invitations');
  expect(html(0)).toContain('href="/communities/invites"');
  expect(html(0)).toContain(en.communities.inviteTrayTitle);
  expect(html(0)).not.toContain(en.communities.inviteCountUnavailable);
  expect(html(105)).toContain('99+');
});
