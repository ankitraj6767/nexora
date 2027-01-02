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
import type { Controls } from './receipt';
const userId = '11111111-1111-4111-8111-111111111111',
  binding = 'fixture-binding';
const own = { kind: 'signed-in', me: { userId, isSelf: true } };
const initial: Controls = {
  whoCanComment: 'EVERYONE',
  holdForReviewFrom: 'NO_ONE',
  blockedKeywords: ['one\nphrase'],
};
const source = ts.transpileModule(readFileSync(new URL('./page.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
type Page = typeof import('./page');
function fixture({
  viewer = own,
  marker = binding,
  readResult = { kind: 'ready', value: initial },
  locale = 'en',
}: { viewer?: unknown; marker?: string | null; readResult?: unknown; locale?: 'en' | 'hi' } = {}) {
  const t = createTranslator(locale, locale === 'en' ? en : hi);
  const read = vi.fn(() => Promise.resolve(readResult)),
    getBinding = vi.fn(() => Promise.resolve(marker));
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    '@/i18n/server': { getT: () => Promise.resolve(t) },
    '@/lib/viewer': { getViewer: () => Promise.resolve(viewer) },
    '../security/passkey-session': { currentPasskeyBinding: getBinding },
    './actions': { readCommentControls: read },
    './CommentControlsForm': {
      CommentControlsForm: ({
        initial: value,
        userId: actor,
        binding: scope,
      }: {
        initial: Controls;
        userId: string;
        binding: string;
      }) =>
        createElement(
          'form',
          { 'data-owner': actor, 'data-scope': scope },
          value.blockedKeywords.join('|'),
        ),
    },
  };
  const actual = {} as Page;
  const load = compileFunction(source, ['exports', 'require']) as (
    exports: Page,
    find: (name: string) => unknown,
  ) => void;
  load(actual, (path) => {
    if (!(path in deps)) throw Error('Unexpected synthetic dependency ' + path);
    return deps[path];
  });
  return {
    read,
    getBinding,
    t,
    async render() {
      return renderToStaticMarkup(await actual.default());
    },
  };
}
it('current owner exact read mounts only current form and account-wide settings copy', async () => {
  const f = fixture();
  const html = await f.render();
  expect(f.getBinding).toHaveBeenCalledExactlyOnceWith(userId);
  expect(f.read).toHaveBeenCalledExactlyOnceWith(userId, binding);
  expect(html).toContain(`data-owner="${userId}" data-scope="${binding}"`);
  expect(html).toContain('one\nphrase');
  expect(html).toContain(f.t('settings.commentControlsPage.lead'));
});
it.each([
  { viewer: { kind: 'anonymous' } },
  { viewer: { kind: 'signed-in', me: { userId, isSelf: false } } },
  { marker: null },
])('unavailable current scope %j exposes no settings form', async (params) => {
  const f = fixture(params);
  const html = await f.render();
  expect(f.read).not.toHaveBeenCalled();
  expect(html).not.toContain('<form');
  expect(html).toContain(f.t('settings.commentControlsPage.loadError'));
});
it.each(['denied', 'unavailable', 'retired'])(
  'known %s result displays no defaults or private controls',
  async (kind) => {
    const f = fixture({ readResult: { kind }, locale: 'hi' });
    const html = await f.render();
    expect(html).not.toContain('<form');
    expect(html).not.toContain('one\nphrase');
    expect(html).toContain(
      f.t(
        kind === 'denied'
          ? 'settings.commentControlsPage.denied'
          : 'settings.commentControlsPage.loadError',
      ),
    );
  },
);
