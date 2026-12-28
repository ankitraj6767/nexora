import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import type { ProfileResult } from './profile-read';
type Page = typeof import('./page').default;
const source = ts.transpileModule(readFileSync(new URL('./page.tsx', import.meta.url), 'utf8'), {
  fileName: 'page.tsx',
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
    jsx: ts.JsxEmit.ReactJSX,
  },
}).outputText;
const load = compileFunction(source, ['exports', 'require']) as (
  out: { default: Page },
  dep: (name: string) => unknown,
) => void;
async function render(result: ProfileResult) {
  const read = vi.fn().mockResolvedValue(result);
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': {
      default: ({ href, children }: { href: string; children: ReactNode }) =>
        createElement('a', { href }, children),
    },
    './profile-read': { readProfile: read },
    '@/components/ui': {
      PageHeader: ({ title, action }: { title: string; action?: ReactNode }) =>
        createElement(Fragment, null, createElement('h1', null, title), action),
      VerifiedBadge: () => createElement('span', null, 'Verified badge'),
      EmptyState: ({ title, body, action }: { title: string; body: string; action?: ReactNode }) =>
        createElement(Fragment, null, createElement('p', null, title, body), action),
      ErrorNote: ({ message }: { message: string }) =>
        createElement('p', { role: 'alert' }, message),
      AccessNotice: ({ what }: { what: string }) => createElement('p', null, `Denied: ${what}`),
    },
    './ProfileForm': {
      ProfileForm: ({ profile }: { profile: { userId: string } }) =>
        createElement('button', { 'data-profile': profile.userId }, 'Edit fixture'),
    },
    './ProfileImageSlot': {
      ProfileImageSlot: ({
        slot,
        ownerId,
        initialAssetId,
        currentUrl,
        processing,
      }: {
        slot: string;
        ownerId: string;
        initialAssetId: string | null;
        currentUrl?: string;
        processing: boolean;
      }) =>
        createElement(
          'div',
          {
            'data-slot': slot,
            'data-id': initialAssetId,
            'data-url': currentUrl,
            'data-owner': ownerId,
          },
          processing ? 'Processing fixture' : 'Image fixture',
        ),
    },
    '@/lib/format': { shortDate: (s: string) => s },
  };
  const out = {} as { default: Page };
  load(out, (n) => {
    if (!(n in deps)) throw Error(n);
    return deps[n];
  });
  return {
    read,
    html: renderToStaticMarkup(await out.default()),
  };
}

const id = '00000000-0000-4000-8000-000000000003';
const asset = '00000000-0000-4000-8000-000000000004';
const text = {
  userId: id,
  values: {
    displayName: 'Synthetic creator',
    bio: '',
    pronouns: '',
    locationText: '',
    websiteUrl: '',
    workplace: '',
    education: '',
  },
  links: [],
};
const summary = { displayName: 'Synthetic creator', verified: false, canSchedule: true };
it('native true schedule permission displayed as permission not account type; exact profile/asset controls', async () => {
  const result = await render({
    status: 'ready',
    profile: {
      ownerId: id,
      summary,
      text,
      avatar: { assetId: asset, url: 'https://synthetic.example/photo', processing: false },
      cover: { assetId: null, processing: false },
    },
  });
  expect(result.html).toContain('Post scheduling');
  expect(result.html).toContain('Available');
  expect(result.html).not.toContain('Creator or business');
  expect(result.html).not.toContain('Personal');
  expect(result.html).toContain('data-profile="' + id + '"');
  expect(result.html).toContain('data-owner="' + id + '"');
  expect(result.html).toContain('data-slot="avatar" data-id="' + asset + '"');
});
it('false vs missing permission truthful, image preview and text unavailability independent', async () => {
  const result = await render({
    status: 'ready',
    profile: {
      ownerId: id,
      summary: { ...summary, canSchedule: false },
      text: null,
      avatar: null,
      cover: {
        assetId: asset,
        processing: false,
        note: 'The current image preview is unavailable.',
      },
    },
  });
  expect(result.html).toContain('Not available');
  expect(result.html).toContain('current profile photo could not be confirmed');
  expect(result.html).toContain('The current image preview is unavailable');
  expect(result.html).not.toContain('data-slot="avatar"');
  expect(result.html).not.toContain('data-profile');
  const unknown = await render({
    status: 'ready',
    profile: {
      ownerId: id,
      summary: { ...summary, canSchedule: null },
      text,
      avatar: null,
      cover: null,
    },
  });
  expect(unknown.html).toContain('Not confirmed');
});
it('native denied or unavailable own receipt never shows image or text controls', async () => {
  for (const status of ['denied', 'unavailable'] as const) {
    const result = await render({ status });
    expect(result.html).toContain(
      status === 'denied' ? 'Denied: your profile' : 'Your own profile could not be confirmed',
    );
    expect(result.html).not.toContain('data-profile');
    expect(result.html).not.toContain('data-slot');
  }
});
