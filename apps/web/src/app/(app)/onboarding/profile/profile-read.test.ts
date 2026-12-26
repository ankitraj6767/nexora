import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import { ownProfileDraft, type OwnProfileDraft } from '../profile-draft';

const api = vi.fn<(path: string, options: unknown) => Promise<unknown>>();
const source = ts.transpileModule(readFileSync(new URL('./page.tsx', import.meta.url), 'utf8'), {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    esModuleInterop: true,
    jsx: ts.JsxEmit.ReactJSX,
  },
}).outputText;
const exports = {} as typeof import('./page');
const deps: Record<string, unknown> = {
  'react/jsx-runtime': { Fragment, jsx, jsxs },
  'next/link': ({ children, href }: { children: ReactNode; href: string }) =>
    createElement('a', { href }, children),
  '@/lib/api': { api },
  '@/i18n/server': { getT: () => Promise.resolve((key: string) => key) },
  '../../settings/own-list-scope': {
    ownListScope: () =>
      Promise.resolve({
        userId: '0191bedb-95c0-7000-8000-000000000002',
        binding: 'fixture-binding',
      }),
  },
  '../OnboardingShell': { OnboardingShell: ({ children }: { children: ReactNode }) => children },
  '../OnboardingAdvance': {
    OnboardingAdvance: ({ label }: { label: string }) => createElement('button', null, label),
  },
  '../profile-draft': { ownProfileDraft },
  '../OnboardingProfileForm': {
    OnboardingProfileForm: ({ initial }: { initial: OwnProfileDraft }) =>
      createElement(
        'form',
        { 'data-owner': initial.userId },
        createElement('textarea', { defaultValue: initial.bio }),
      ),
  },
};
const load = compileFunction(source, ['exports', 'require']) as (
  exports: typeof import('./page'),
  require: (id: string) => unknown,
) => void;
load(exports, (id) => {
  if (!(id in deps)) throw new Error('Unknown dependency ' + id);
  return deps[id];
});

it('renders existing private profile values only on a confirmed own read, never on a failed read', async () => {
  api.mockImplementationOnce((_path, options) => {
    (options as { onHeaders: (headers: Headers) => void }).onHeaders(
      new Headers({ 'content-type': 'application/json' }),
    );
    return Promise.resolve({
      isSelf: true,
      userId: '0191bedb-95c0-7000-8000-000000000002',
      handle: 'fixture-owner',
      bio: 'Existing private bio',
    });
  });
  const loaded = renderToStaticMarkup(await exports.default());
  expect(loaded).toContain('<form');
  expect(loaded).toContain('Existing private bio');
  api.mockRejectedValueOnce(new Error('Unavailable'));
  const denied = renderToStaticMarkup(await exports.default());
  expect(denied).not.toContain('<form');
  expect(denied).not.toContain('Existing private bio');
  expect(denied).toContain('role="alert"');
  expect(denied).toContain('href="/onboarding/profile"');
  expect(denied).toContain('common.skip');
});
