import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, Fragment, type ReactNode } from 'react';
import { jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import * as actualApi from '@/lib/api';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('@/lib/session', () => ({
  getAccessToken: vi.fn(() => Promise.resolve('synthetic-session')),
  getRefreshToken: vi.fn(),
  clearSession: vi.fn(),
  setSession: vi.fn(),
  toSessionTokens: vi.fn(),
}));
type Page = () => Promise<ReactNode>;

function loadModule(url: URL): Record<string, unknown> {
  const result = ts.transpileModule(readFileSync(url, 'utf8'), {
    fileName: url.pathname,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      esModuleInterop: true,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
  const exports: Record<string, unknown> = {};
  const load = compileFunction(result, ['exports', 'require'], { filename: url.pathname }) as (
    target: Record<string, unknown>,
    dependency: (id: string) => unknown,
  ) => void;
  load(exports, (id: string) => {
    if (id === 'react/jsx-runtime') return { jsx, jsxs, Fragment };
    if (id === 'next/link')
      return function FixtureLink(props: { children: ReactNode; href: string }) {
        return createElement('a', { href: props.href }, props.children);
      };
    if (id === '@/lib/api') return actualApi;
    if (id === '@/lib/viewer')
      return {
        getViewer: () =>
          Promise.resolve({ kind: 'signed-in', me: { userId: 'fixture-owner', isSelf: true } }),
      };
    if (id.endsWith('/passkey-session'))
      return { currentPasskeyBinding: () => Promise.resolve('fixture-binding') };
    if (id === '@/i18n/server') return { getT: () => Promise.resolve((key: string) => key) };
    if (id.endsWith('/PreferencesForm'))
      return {
        PreferencesForm: ({ initial }: { initial: { categories: unknown[] } }) =>
          createElement(
            'div',
            { 'data-notification-form': true },
            JSON.stringify(initial.categories),
          ),
      };
    if (id === '../OnboardingAdvance') return { OnboardingAdvance: () => null };
    if (id === '../OnboardingShell')
      return {
        OnboardingShell: ({ children }: { children: ReactNode }) =>
          createElement(Fragment, null, children),
        nextStep: () => '/onboarding/next',
      };
    if (id.endsWith('/notification-read') || id.endsWith('/notification-view')) {
      return loadModule(new URL(id + '.ts', url));
    }
    throw new Error('Unexpected server dependency: ' + id);
  });
  return exports;
}

const NotificationSettingsPage = loadModule(new URL('./page.tsx', import.meta.url)).default as Page;
const OnboardingNotifications = loadModule(
  new URL('../../onboarding/notifications/page.tsx', import.meta.url),
).default as Page;

const upstream = vi.fn<typeof fetch>();
const current = {
  categories: [{ category: 'COMMENT', inApp: true, push: false, email: false }],
  previewMode: 'GENERIC',
  quietHoursStart: null,
  quietHoursEnd: null,
  pushAvailable: false,
  emailAvailable: false,
  customised: true,
};

beforeEach(() => {
  upstream.mockReset();
  vi.stubGlobal('fetch', upstream);
});
afterEach(() => vi.unstubAllGlobals());

const routes = [
  { name: 'settings', page: NotificationSettingsPage, href: '/settings/notifications' },
  { name: 'onboarding', page: OnboardingNotifications, href: '/onboarding/notifications' },
];

it.each(routes)('$name renders the saved flags only after a whole JSON 200', async ({ page }) => {
  upstream.mockResolvedValueOnce(
    Response.json(current, { headers: { 'content-type': 'application/json; charset=UTF-8' } }),
  );
  const html = renderToStaticMarkup(await page());
  expect(html).toContain('data-notification-form');
  expect(html).toContain('COMMENT');
  expect(html).toContain('&quot;email&quot;:false');
  expect(upstream).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining('/api/v1/users/me/notification-preferences'),
    expect.objectContaining({ method: 'GET', cache: 'no-store' }),
  );
});

const samples = [
  ['queued', () => Response.json(current, { status: 202 })],
  ['partial', () => Response.json(current, { status: 206 })],
  ['ranged', () => Response.json(current, { headers: { 'content-range': 'bytes 0-10/64' } })],
  [
    'mixed media',
    () => Response.json(current, { headers: { 'content-type': 'application/json, text/plain' } }),
  ],
  ['wrong media', () => Response.json(current, { headers: { 'content-type': 'text/plain' } })],
  ['wrong shape', () => Response.json({ ...current, categories: undefined })],
  ['empty shape', () => Response.json({ ...current, categories: [] })],
  [
    'duplicate category',
    () => Response.json({ ...current, categories: [...current.categories, ...current.categories] }),
  ],
] as const;
for (const { name, page, href } of routes) {
  it.each(samples)(`${name}: %s does not expose settings switches`, async (_, reply) => {
    upstream.mockResolvedValueOnce(reply());
    const html = renderToStaticMarkup(await page());
    expect(html).not.toContain('data-notification-form');
    expect(html).toContain('role="alert"');
    expect(html).toContain(`href="${href}"`);
    expect(upstream).toHaveBeenCalledTimes(1);
    expect(upstream.mock.calls[0]?.[1]?.method).toBe('GET');
  });
}

it('reports an unconfirmed read without waiting for a cloned response stream to cancel', async () => {
  let finishCancel: () => void = () => {};
  const cancellation = new Promise<void>((resolve) => {
    finishCancel = resolve;
  });
  const cancel = vi.fn(() => cancellation);
  const response = Response.json(current, { status: 202 });
  Object.defineProperty(response, 'body', { value: { cancel } });
  upstream.mockResolvedValueOnce(response);
  const pending = NotificationSettingsPage().then((page) => renderToStaticMarkup(page));
  const sentinel = Symbol('response stalled');
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const observed = await Promise.race([
      pending,
      new Promise<typeof sentinel>((resolve) => {
        timer = setTimeout(() => resolve(sentinel), 125);
      }),
    ]);
    expect(observed).not.toBe(sentinel);
    expect(observed).toContain('href="/settings/notifications"');
    expect(observed).not.toContain('data-notification-form');
    expect(cancel).toHaveBeenCalledTimes(1);
  } finally {
    clearTimeout(timer);
    finishCancel();
    await pending;
  }
});
