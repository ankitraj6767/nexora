import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import ts from 'typescript';
import { expect, it } from 'vitest';
import { ApiError } from '@/lib/api';

type Route = typeof import('./page').default;
const code = ts.transpileModule(readFileSync(new URL('./page.tsx', import.meta.url), 'utf8'), {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
    jsx: ts.JsxEmit.ReactJSX,
  },
}).outputText;
async function render(own: unknown) {
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': {
      jsx: (type: unknown, props: unknown) => ({ type, props }),
      jsxs: (type: unknown, props: unknown) => ({ type, props }),
      Fragment: Symbol('fragment'),
    },
    'next/link': {},
    '@/lib/api': {
      ApiError,
      api: (path: string) => {
        if (path === '/api/v1/communities?limit=20')
          return Promise.resolve({ items: [], nextCursor: null });
        if (path === '/api/v1/communities/mine?limit=20')
          return own instanceof Error ? Promise.reject(own) : Promise.resolve(own);
        throw Error('Unexpected community fixture path ' + path);
      },
    },
    '@/i18n/server': { getT: () => Promise.resolve(String) },
    './community-invite-count': { readCommunityInviteCount: () => Promise.resolve(0) },
    './CommunityInvitationLink': {},
    './CommunityCard': {},
  };
  const exports = {} as { default: Route };
  (
    compileFunction(code, ['exports', 'require']) as (
      mod: typeof exports,
      require: (key: string) => unknown,
    ) => void
  )(exports, (key) => {
    if (!(key in deps)) throw Error('Unexpected community fixture ' + key);
    return deps[key];
  });
  return JSON.stringify(await exports.default({ searchParams: Promise.resolve({}) }));
}
it('own review anchor remains available and never disguises unavailable own read as empty', async () => {
  const unavailable = await render(new TypeError('Synthetic unavailable'));
  expect(unavailable).toContain('mine-heading');
  expect(unavailable).toContain('communities.mineUnavailable');
  expect(unavailable).not.toContain('communities.mineEmpty');
  const empty = await render({ items: [], nextCursor: null, totalCount: null });
  expect(empty).toContain('mine-heading');
  expect(empty).toContain('communities.mineEmpty');
  expect(empty).not.toContain('communities.mineUnavailable');
});
