import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import * as React from 'react';
import { createElement } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import * as apiModule from '@/lib/api';
import * as sessionModule from '@/lib/session';
import { brand } from '@nexora/design-tokens';
import { signOut } from './(auth)/actions';
import { renderToStaticMarkup } from 'react-dom/server';
import { redirect } from 'next/navigation';
import {
  api,
  ApiError,
  redirectUnauthenticated,
  sessionRefreshUnavailable,
  apiOrForbidden,
} from '@/lib/api';
import { hasSession, getAccessToken } from '@/lib/session';
import {
  staffStepUpScope,
  tokenStaffStepUpScope,
  type StaffStepUpScope,
} from '@/lib/staff-step-up-scope';

vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: vi.fn(),
  redirectUnauthenticated: vi.fn(),
  sessionRefreshUnavailable: vi.fn(),
  apiOrForbidden: vi.fn(),
}));
vi.mock('@/lib/session', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/session')>()),
  hasSession: vi.fn(),
  getAccessToken: vi.fn(),
}));
vi.mock('./(auth)/actions', () => ({ signOut: vi.fn() }));

// Next compiles JSX in production; Vitest preserves JSX in this workspace. Use the same
// explicit transpilation harness used by the existing TSX component tests.
let receivedScope: StaffStepUpScope | null | undefined;
const dependencies: Record<string, unknown> = {
  'react/jsx-runtime': { Fragment, jsx, jsxs },
  react: React,
  'next/link': { default: (props: React.ComponentProps<'a'>) => createElement('a', props) },
  'next/navigation': { redirect },
  '@nexora/design-tokens': { brand },
  '@/lib/api': apiModule,
  '@/lib/session': sessionModule,
  '@/lib/staff-step-up-scope': { staffStepUpScope, tokenStaffStepUpScope },
  './HardwareFactorUpgrade': {
    HardwareFactorUpgrade: () => createElement('button', null, 'Use registered passkey'),
  },
  './StaffStepUpScopeProvider': {
    StaffStepUpScopeProvider: ({
      scope,
      children,
    }: {
      scope: StaffStepUpScope | null;
      children: React.ReactNode;
    }) => {
      receivedScope = scope;
      return createElement(React.Fragment, null, children);
    },
  },
  '../(auth)/actions': { signOut },
};
function loadDefault<T>(path: string): T {
  const { outputText } = ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
    fileName: path,
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  });
  const compiled = {} as { default: T };
  const load = compileFunction(outputText, ['exports', 'require']) as (
    exports: typeof compiled,
    require: (specifier: string) => unknown,
  ) => void;
  load(compiled, (specifier) => {
    if (!(specifier in dependencies)) throw new Error(`Unexpected dependency: ${specifier}`);
    return dependencies[specifier];
  });
  return compiled.default;
}
const ProtectedLayout =
  loadDefault<typeof import('./(console)/layout').default>('./(console)/layout.tsx');
const ErrorBoundary = loadDefault<typeof import('./error').default>('./error.tsx');

beforeEach(() => {
  vi.resetAllMocks();
  receivedScope = undefined;
  vi.mocked(hasSession).mockResolvedValue(true);
  vi.mocked(sessionRefreshUnavailable).mockResolvedValue(false);
  vi.mocked(redirectUnauthenticated).mockRejectedValue(new Error('EXPIRED_ROUTE'));
  vi.mocked(redirect).mockImplementation(() => {
    throw new Error('LOGIN_ROUTE');
  });
});

describe('protected workspace recovery', () => {
  it('binds guarded controls to the verified current staff view without rendering a token', async () => {
    const userId = '00000000-0000-4000-8000-000000000001';
    const sid = '00000000-0000-4000-8000-000000000002';
    const token = `synthetic.${Buffer.from(JSON.stringify({ sub: userId, sid })).toString('base64url')}.fixture`;
    vi.mocked(api).mockResolvedValueOnce({ userId, handle: 'synthetic' });
    vi.mocked(getAccessToken).mockResolvedValueOnce(token);
    const html = renderToStaticMarkup(await ProtectedLayout({ children: 'Protected fixture' }));
    expect(html).toContain('Protected fixture');
    expect(receivedScope).toEqual(staffStepUpScope(token, userId));
    expect(JSON.stringify(receivedScope)).not.toContain(token);
    expect(html).not.toContain(token);
  });

  it('throws transient failure to the retry boundary instead of redirecting to login', async () => {
    const outage = new ApiError(503, undefined, 'Synthetic dependency outage');
    vi.mocked(api).mockRejectedValueOnce(outage);
    await expect(ProtectedLayout({ children: 'Protected fixture' })).rejects.toBe(outage);
    expect(redirect).not.toHaveBeenCalled();
    expect(redirectUnauthenticated).not.toHaveBeenCalled();
  });

  it('routes a confirmed dead session through the cookie-clearing transition', async () => {
    vi.mocked(api).mockRejectedValueOnce(new ApiError(401, undefined, 'Synthetic stale cookie'));
    await expect(ProtectedLayout({ children: 'Protected fixture' })).rejects.toThrow(
      'EXPIRED_ROUTE',
    );
    expect(redirectUnauthenticated).toHaveBeenCalledTimes(1);
    expect(redirect).not.toHaveBeenCalled();
  });

  it('shows refusal without exposing protected content or bouncing a valid session through login', async () => {
    vi.mocked(api).mockRejectedValueOnce(new ApiError(403, undefined, 'Denied'));
    const html = renderToStaticMarkup(await ProtectedLayout({ children: 'Protected fixture' }));
    expect(html).toContain('Console access unavailable');
    expect(html).not.toContain('Protected fixture');
    expect(html).toContain('Sign out');
    expect(redirect).not.toHaveBeenCalled();
  });

  it('does not show sign-in merely because the access cookie is absent during temporary refresh failure', async () => {
    vi.mocked(hasSession).mockResolvedValue(false);
    vi.mocked(sessionRefreshUnavailable).mockResolvedValue(true);
    await expect(ProtectedLayout({ children: 'Protected fixture' })).rejects.toMatchObject({
      status: 503,
    });
    expect(redirect).not.toHaveBeenCalled();
  });

  it('offers a retry without rendering internal error details', () => {
    const html = renderToStaticMarkup(
      createElement(ErrorBoundary, {
        error: Object.assign(new Error('internal synthetic detail'), {
          digest: 'fixture-reference',
        }),
        reset: vi.fn(),
      }),
    );
    expect(html).toContain('Try again');
    expect(html).toContain('fixture-reference');
    expect(html).not.toContain('internal synthetic detail');
  });
  it('hardware-gated session offers existing enrolled passkey without showing protected content', async () => {
    const userId = '00000000-0000-4000-8000-000000000001';
    const sid = '00000000-0000-4000-8000-000000000002';
    vi.mocked(getAccessToken).mockResolvedValueOnce(
      `synthetic.${Buffer.from(JSON.stringify({ sub: userId, sid })).toString('base64url')}.fixture`,
    );
    vi.mocked(api).mockRejectedValueOnce(
      new ApiError(
        403,
        { error: { code: 'MFA_REQUIRED', message: 'Two-factor required' } },
        'MFA required',
      ),
    );
    vi.mocked(apiOrForbidden).mockResolvedValueOnce({
      totpEnrolled: true,
      webauthnAvailable: true,
      webauthnCredentials: 1,
    });
    const html = renderToStaticMarkup(await ProtectedLayout({ children: 'Protected fixture' }));
    expect(html).toContain('Use registered passkey');
    expect(html).toContain('Sign out');
    expect(html).not.toContain('Protected fixture');
  });
  it('preserves the existing staff hardware-factor explanation', async () => {
    vi.mocked(api).mockRejectedValueOnce(
      new ApiError(
        403,
        {
          error: { code: 'MFA_REQUIRED', message: 'Two-factor required' },
        },
        'MFA required',
      ),
    );
    vi.mocked(apiOrForbidden).mockResolvedValueOnce({
      totpEnrolled: true,
      webauthnAvailable: true,
      webauthnCredentials: 0,
    });
    const html = renderToStaticMarkup(await ProtectedLayout({ children: 'Protected fixture' }));
    expect(html).toContain('A security key is required');
    expect(html).not.toContain('Protected fixture');
    expect(redirectUnauthenticated).not.toHaveBeenCalled();
  });
});
