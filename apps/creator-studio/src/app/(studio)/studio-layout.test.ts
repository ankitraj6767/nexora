import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api';
import { ownAuthorId } from './content/post-receipt';
import { brand } from '@nexora/design-tokens';
const source = ts.transpileModule(readFileSync(new URL('./layout.tsx', import.meta.url), 'utf8'), {
  fileName: 'layout.tsx',
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
    jsx: ts.JsxEmit.ReactJSX,
  },
}).outputText;
type Layout = typeof import('./layout').default;
const load = compileFunction(source, ['exports', 'require']) as (
  out: { default: Layout },
  dep: (name: string) => unknown,
) => void;
const userId = '00000000-0000-4000-8000-000000000001';
function fixture() {
  const api = vi.fn(),
    hasSession = vi.fn().mockResolvedValue(true),
    refreshUnavailable = vi.fn().mockResolvedValue(false);
  const redirect = vi.fn((path: string) => {
    throw Error('redirect:' + path);
  });
  const redirectUnauthenticated = vi.fn(() => {
    throw Error('native unauthenticated');
  });
  const sessionUnavailableError = vi.fn(
    () =>
      new ApiError(
        503,
        { error: { code: 'DEPENDENCY_UNAVAILABLE', message: 'Session unavailable' } },
        'Session unavailable',
      ),
  );
  const deps: Record<string, unknown> = {
    'react/jsx-runtime': { Fragment, jsx, jsxs },
    'next/link': {
      default: ({ href, children }: { href: string; children: ReactNode }) =>
        createElement('a', { href }, children),
    },
    'next/navigation': { redirect },
    '@nexora/design-tokens': { brand },
    '@/lib/session': { hasSession },
    '@/lib/api': {
      api,
      ApiError,
      redirectUnauthenticated,
      sessionRefreshUnavailable: refreshUnavailable,
      sessionUnavailableError,
    },
    '../(auth)/actions': { signOut: '/fixture-signout' },
    './content/post-receipt': { ownAuthorId },
  };
  const out = {} as { default: Layout };
  load(out, (name) => {
    if (!(name in deps)) throw Error(name);
    return deps[name];
  });
  const render = async () =>
    renderToStaticMarkup(
      await out.default({ children: createElement('p', null, 'Synthetic child content') }),
    );
  return {
    api,
    hasSession,
    refreshUnavailable,
    redirect,
    redirectUnauthenticated,
    sessionUnavailableError,
    render,
  };
}
it('exact native200 current self includes existing navigation/child and own handle', async () => {
  const f = fixture();
  f.api.mockResolvedValue({ userId, isSelf: true, handle: 'fixture' });
  const html = await f.render();
  expect(f.api).toHaveBeenCalledExactlyOnceWith('/api/v1/users/me', {
    expectedStatus: 200,
    cache: 'no-store',
  });
  expect(html).toContain('@fixture');
  expect(html).toContain('Synthetic child content');
  expect(html).toContain('Sign out');
  expect(html).toContain('Monetization');
  expect(html).toContain('href="/events"');
  expect(html).toContain('Events');
  expect(f.redirect).not.toHaveBeenCalled();
});
it.each([
  null,
  {},
  { userId, isSelf: false },
  { userId: 'bad', isSelf: true },
  { userId, isSelf: true, handle: 42 },
])('malformed/nonself current receipt uses retry boundary without login/logout %j', async (raw) => {
  const f = fixture();
  f.api.mockResolvedValue(raw);
  await expect(f.render()).rejects.toMatchObject({ status: 503, code: 'DEPENDENCY_UNAVAILABLE' });
  expect(f.redirect).not.toHaveBeenCalled();
  expect(f.redirectUnauthenticated).not.toHaveBeenCalled();
});
it('valid own receipt without handle preserves signed-in shell without fabricated identity', async () => {
  const f = fixture();
  f.api.mockResolvedValue({ userId, isSelf: true });
  expect(await f.render()).toContain('signed in');
});
it('native403 remains access denied; actual401 remains existing unauthenticated redirect', async () => {
  const f = fixture();
  f.api.mockRejectedValueOnce(
    new ApiError(403, { error: { code: 'FORBIDDEN', message: 'Denied' } }, ''),
  );
  const html = await f.render();
  expect(html).toContain('Studio access unavailable');
  expect(html).not.toContain('Synthetic child content');
  expect(f.redirectUnauthenticated).not.toHaveBeenCalled();
  f.api.mockRejectedValueOnce(
    new ApiError(401, { error: { code: 'SESSION_REVOKED', message: 'Revoked' } }, ''),
  );
  await expect(f.render()).rejects.toThrow('native unauthenticated');
  expect(f.redirectUnauthenticated).toHaveBeenCalledOnce();
});
it('no session preserves login; pre-existing refresh unavailable preserves retry and no read', async () => {
  const f = fixture();
  f.hasSession.mockResolvedValue(false);
  await expect(f.render()).rejects.toThrow('redirect:/login');
  expect(f.api).not.toHaveBeenCalled();
  f.refreshUnavailable.mockResolvedValue(true);
  await expect(f.render()).rejects.toMatchObject({ status: 503 });
  expect(f.sessionUnavailableError).toHaveBeenCalledOnce();
  expect(f.api).not.toHaveBeenCalled();
});
