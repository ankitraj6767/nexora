import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import { createTranslator } from '@/i18n/translate';
import en from '@/i18n/messages/en.json';
import hi from '@/i18n/messages/hi.json';
import { standaloneUuid } from '@/lib/standalone-audience';
const postId = '11111111-1111-4111-8111-111111111111',
  ownerId = '22222222-2222-4222-8222-222222222222',
  binding = 'fixture-binding';
const own = { kind: 'signed-in', me: { userId: ownerId, isSelf: true } };
const source = ts.transpileModule(readFileSync(new URL('./page.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
type Page = typeof import('./page');
function fixture({
  viewer = own,
  marker = binding,
  result = { kind: 'ready', audience: 'FRIENDS', revision: 'a'.repeat(64) },
  locale = 'en',
  selected = postId,
}: {
  viewer?: unknown;
  marker?: string | null;
  result?: unknown;
  locale?: 'en' | 'hi';
  selected?: string;
} = {}) {
  const t = createTranslator(locale, locale === 'en' ? en : hi),
    read = vi.fn(() => Promise.resolve(result)),
    currentBinding = vi.fn(() => Promise.resolve(marker));
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    '@/i18n/server': { getT: () => Promise.resolve(t) },
    '@/lib/viewer': { getViewer: () => Promise.resolve(viewer) },
    '@/lib/seo': { NOINDEX: { index: false, follow: false } },
    '@/lib/standalone-audience': { standaloneUuid },
    '../../../settings/security/passkey-session': { currentPasskeyBinding: currentBinding },
    './actions': { readStandaloneAudience: read },
    './StandaloneAudienceForm': {
      StandaloneAudienceForm: ({
        postId: target,
        ownerId: owner,
        binding: scope,
        initial,
        initialRevision,
      }: {
        postId: string;
        ownerId: string;
        binding: string;
        initial: string;
        initialRevision: string;
      }) =>
        createElement('form', {
          'data-target': target,
          'data-owner': owner,
          'data-scope': scope,
          'data-audience': initial,
          'data-revision': initialRevision,
        }),
    },
  };
  const actual = {} as Page;
  const load = compileFunction(source, ['exports', 'require']) as (
    exports: Page,
    find: (path: string) => unknown,
  ) => void;
  load(actual, (path) => {
    if (!(path in deps)) throw Error('Unexpected synthetic dependency ' + path);
    return deps[path];
  });
  return {
    t,
    read,
    currentBinding,
    metadata: actual.generateMetadata,
    async render() {
      return renderToStaticMarkup(
        await actual.default({ params: Promise.resolve({ postId: selected }) }),
      );
    },
  };
}
it('authenticated current own route mounts exact selected target, minimal audience, back link and noindex', async () => {
  const f = fixture();
  const html = await f.render();
  expect(f.currentBinding).toHaveBeenCalledExactlyOnceWith(ownerId);
  expect(f.read).toHaveBeenCalledExactlyOnceWith(postId, ownerId, binding);
  expect(html).toContain(
    `data-target="${postId}" data-owner="${ownerId}" data-scope="${binding}" data-audience="FRIENDS"`,
  );
  expect(html).toContain(`href="/p/${postId}"`);
  expect(html).toContain(`data-revision="${'a'.repeat(64)}"`);
  expect(await f.metadata()).toEqual({
    title: f.t('post.standaloneAudience.title'),
    robots: { index: false, follow: false },
  });
});
it.each([
  { viewer: { kind: 'anonymous' } },
  { viewer: { kind: 'signed-in', me: { userId: ownerId, isSelf: false } } },
  { marker: null },
  { selected: 'invalid' },
])('unavailable exact owner/target %j never reads or renders audience controls', async (params) => {
  const f = fixture(params);
  const html = await f.render();
  expect(f.read).not.toHaveBeenCalled();
  expect(html).not.toContain('<form');
  expect(html).toContain(f.t('post.standaloneAudience.unavailable'));
});
it.each(['unavailable', 'retired'])(
  'unconfirmed receipt %s shows no guessed current audience and exact review in Hindi',
  async (kind) => {
    const f = fixture({ result: { kind }, locale: 'hi' });
    const html = await f.render();
    expect(html).not.toContain('<form');
    expect(html).toContain(f.t('post.standaloneAudience.unavailable'));
    expect(html).toContain(`href="/posts/${postId}/audience"`);
  },
);
