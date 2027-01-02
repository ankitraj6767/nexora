import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it } from 'vitest';
import en from '@/i18n/messages/en.json';
import hi from '@/i18n/messages/hi.json';
import { createTranslator } from '@/i18n/translate';
import { filterSettings } from '../settings-search';
type Page = typeof import('../page');
const code = ts.transpileModule(readFileSync(new URL('../page.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
it.each(['en', 'hi'] as const)(
  'actual settings entry discoverable through translated settings search %s',
  async (locale) => {
    const t = createTranslator(locale, locale === 'en' ? en : hi);
    const actual = {} as Page;
    const deps: Record<string, unknown> = {
      'react/jsx-runtime': { Fragment, jsx, jsxs },
      '@/i18n/server': { getT: () => Promise.resolve(t) },
      './SettingsSearch': {
        SettingsSearch: ({
          sections,
        }: {
          sections: { href: string; label: string; description: string }[];
        }) =>
          createElement(
            'div',
            null,
            filterSettings(sections, locale === 'en' ? 'comment' : 'टिप्पणी').map((row) =>
              createElement('a', { href: row.href, key: row.href }, row.label),
            ),
          ),
      },
    };
    const load = compileFunction(code, ['exports', 'require']) as (
      exports: Page,
      find: (name: string) => unknown,
    ) => void;
    load(actual, (path) => {
      if (!(path in deps)) throw Error('Unexpected fixture dependency ' + path);
      return deps[path];
    });
    expect(renderToStaticMarkup(await actual.default())).toContain(
      'href="/settings/comment-controls"',
    );
  },
);
