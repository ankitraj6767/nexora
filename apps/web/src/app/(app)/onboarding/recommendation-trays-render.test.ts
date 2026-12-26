import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';

const owner = { userId: 'owner', binding: 'session' };
const person = vi.fn(),
  community = vi.fn();
const deps: Record<string, unknown> = {
  'react/jsx-runtime': { Fragment, jsx, jsxs },
  'next/link': {
    __esModule: true,
    default: ({ href, children }: { href: string; children: ReactNode }) =>
      createElement('a', { href }, children),
  },
  '@/i18n/server': { getT: () => Promise.resolve((key: string) => key) },
  '@/lib/search-origin': { ONBOARDING_PEOPLE_ORIGIN: 'onboarding', searchPath: () => '/search' },
  '../../settings/own-list-scope': { ownListScope: () => Promise.resolve(owner) },
  '../recommendation-trays': { readPeopleTray: person, readCommunitiesTray: community },
  '../OnboardingShell': { OnboardingShell: ({ children }: { children: ReactNode }) => children },
  '../OnboardingAdvance': {
    OnboardingAdvance: ({ label }: { label: string }) => createElement('button', null, label),
  },
  '../../discover/PersonSuggestion': {
    PersonSuggestion: ({ person }: { person: { displayName: string } }) =>
      createElement('span', null, person.displayName),
  },
  '../../discover/CommunitySuggestion': {
    CommunitySuggestion: ({ community }: { community: { name: string } }) =>
      createElement('span', null, community.name),
  },
};
function compile(path: string): () => Promise<ReactNode> {
  const { outputText } = ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  });
  const exports: { default?: () => Promise<ReactNode> } = {};
  const load = compileFunction(outputText, ['exports', 'require']) as (
    target: typeof exports,
    find: (name: string) => unknown,
  ) => void;
  load(exports, (name) => {
    if (!(name in deps)) throw Error('Unknown dependency ' + name);
    return deps[name];
  });
  if (!exports.default) throw Error('Missing page');
  return exports.default;
}
const People = compile('./people/page.tsx'),
  Communities = compile('./communities/page.tsx');
it('people outage renders retry rather than false empty and preserves explicit skip', async () => {
  person.mockResolvedValueOnce({ state: 'error' });
  const failed = renderToStaticMarkup(await People());
  expect(failed).toContain('role="alert"');
  expect(failed).toContain('href="/onboarding/people"');
  expect(failed).not.toContain('onboarding.peopleEmpty');
  expect(failed).toContain('common.skip');
  person.mockResolvedValueOnce({ state: 'withheld' });
  const neutral = renderToStaticMarkup(await People());
  expect(neutral).toContain('onboarding.peopleEmpty');
  expect(neutral).not.toContain('role="alert"');
});
it('community partial error retains only visible permitted rows and honest warning, no false empty', async () => {
  community.mockResolvedValueOnce({
    state: 'rows',
    partial: true,
    rows: [
      {
        pick: { candidateId: 'visible' },
        community: { id: 'visible', name: 'Permitted community' },
      },
    ],
  });
  const partial = renderToStaticMarkup(await Communities());
  expect(partial).toContain('Permitted community');
  expect(partial).toContain('onboarding.suggestionsPartial');
  expect(partial).not.toContain('onboarding.communitiesEmpty');
  expect(partial).toContain('common.continue');
  community.mockResolvedValueOnce({ state: 'error' });
  const failed = renderToStaticMarkup(await Communities());
  expect(failed).toContain('role="alert"');
  expect(failed).not.toContain('onboarding.communitiesEmpty');
});
