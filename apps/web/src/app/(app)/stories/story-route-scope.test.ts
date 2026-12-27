import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it } from 'vitest';
const owner = '11111111-1111-4111-8111-111111111111',
  other = '22222222-2222-4222-8222-222222222222';
const source = ts.transpileModule(
  readFileSync(new URL('./StoryRouteScope.tsx', import.meta.url), 'utf8'),
  {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
function fixture(initial: string | undefined) {
  let active = initial,
    cursor = 0;
  const refs: unknown[] = [];
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { jsx, jsxs, Fragment },
    react: {
      useRef(initial: unknown) {
        const i = cursor++;
        if (!(i in refs)) refs[i] = { current: initial };
        return refs[i];
      },
    },
    '@/app/_post/reactions': { useReactionViewer: () => active },
    '@/i18n/client': { useLocale: () => ({ t: (key: string) => key }) },
  };
  const target = {} as typeof import('./StoryRouteScope');
  (
    compileFunction(source, ['exports', 'require']) as (
      out: typeof target,
      req: (name: string) => unknown,
    ) => void
  )(target, (name) => {
    if (!(name in deps)) throw Error('Unrecognized synthetic story scope dependency');
    return deps[name];
  });
  return {
    active: (value: string | undefined) => {
      active = value;
    },
    html: (expected = owner) => {
      cursor = 0;
      return renderToStaticMarkup(
        target.StoryRouteScope({
          owner: expected,
          children: jsx('article', { children: 'Synthetic private current story' }),
        }),
      );
    },
  };
}
it('missing/other initial actor hides all old private children before rendering', () => {
  const pending = fixture(undefined);
  expect(pending.html()).not.toContain('Synthetic private current story');
  pending.active(owner);
  expect(pending.html()).toContain('Synthetic private current story');
  const wrong = fixture(other);
  expect(wrong.html()).toContain('stories.storyScopeChanged');
  wrong.active(owner);
  expect(wrong.html()).not.toContain('Synthetic private current story');
});
it('known current owner then missing/new context retires old payload permanently', () => {
  const f = fixture(owner);
  expect(f.html()).toContain('Synthetic private current story');
  f.active(undefined);
  expect(f.html()).toContain('stories.storyScopeChanged');
  expect(f.html()).not.toContain('Synthetic private current story');
  f.active(owner);
  expect(f.html()).not.toContain('Synthetic private current story');
  const changed = fixture(owner);
  expect(changed.html()).toContain('Synthetic private current story');
  changed.active(other);
  expect(changed.html(other)).not.toContain('Synthetic private current story');
});
