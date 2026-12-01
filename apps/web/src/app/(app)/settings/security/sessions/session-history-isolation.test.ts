import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { createElement, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { beforeEach, expect, it, vi } from 'vitest';
import en from '@/i18n/messages/en.json';
import { createTranslator } from '@/i18n/translate';
import { ApiError } from '@/lib/api';
import { absoluteTime, relativeTime } from '@/lib/format';

type Page = typeof import('./page').default;

const device = {
  sessionId: 'fixture-own-current-id',
  platform: 'web',
  createdAt: '2026-11-01T00:00:00Z',
  current: true,
  authMethods: ['password'],
};
const other = {
  ...device,
  sessionId: 'fixture-own-other-id',
  platform: 'android',
  current: false,
};
const historyRow = {
  at: '2026-11-01T00:00:01Z',
  outcome: 'SUCCESS',
  platform: 'android',
  approximateCity: 'Fixture City',
  newDevice: true,
  currentSession: false,
};

const sessionsPath = '/api/v1/auth/sessions';
const historyPath = '/api/v1/auth/signins?limit=20';
const read = vi.fn<(path: string) => Promise<unknown>>();
const controls = {
  RevokeOthersButton: ({ count }: { count: number }) =>
    createElement('button', null, `fixture-bulk-revoke-${count}`),
  SessionRowActions: ({ sessionId }: { sessionId: string }) =>
    createElement('button', null, sessionId),
};
const dependencies: Record<string, unknown> = {
  'react/jsx-runtime': { Fragment, jsx, jsxs },
  'next/link': {
    __esModule: true,
    default: ({ href, children }: { href: string; children: ReactNode }) =>
      createElement('a', { href }, children),
  },
  '@/lib/api': { api: read, ApiError },
  '@/lib/format': { absoluteTime, relativeTime },
  '@/i18n/server': { getT: () => Promise.resolve(createTranslator('en', en)) },
  './SessionActions': controls,
};

const { outputText } = ts.transpileModule(
  readFileSync(new URL('./page.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'page.tsx',
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  },
);

const compiled = {} as { default: Page };
const load = compileFunction(outputText, ['exports', 'require']) as (
  exports: typeof compiled,
  require: (specifier: string) => unknown,
) => void;

load(compiled, (specifier) => {
  if (!(specifier in dependencies)) throw new Error(`Unexpected dependency: ${specifier}`);
  return dependencies[specifier];
});

const render = async () => renderToStaticMarkup(await compiled.default());
const historyUnavailable = 'We could not load your recent sign-in activity.';
const retry = en.common.retry;
const serverError = (status: number, message: string) => new ApiError(status, undefined, message);

beforeEach(() => {
  read.mockReset();
  read.mockImplementation((path) => {
    if (path === sessionsPath) return Promise.resolve([device, other]);
    if (path === historyPath) return Promise.resolve([historyRow]);
    throw new Error(`Unexpected API path: ${path}`);
  });
});

it.each([429, 500, 503, 504])(
  'retains device actions when only sign-in history fails transiently (%s)',
  async (status) => {
    read.mockImplementation((path) => {
      if (path === sessionsPath) return Promise.resolve([device, other]);
      if (path === historyPath)
        return Promise.reject(serverError(status, 'fixture history response'));
      throw new Error(`Unexpected API path: ${path}`);
    });

    const html = await render();
    expect(html).toContain('fixture-bulk-revoke-1');
    expect(html).toContain(device.sessionId);
    expect(html).toContain(other.sessionId);
    expect(html).toMatch(/<section aria-labelledby="signins"[\s\S]*?role="alert"/);
    expect(html).toContain(historyUnavailable);
    expect(html).toMatch(
      new RegExp(
        `<form (?=[^>]*action="/settings/security/sessions")(?=[^>]*method="get")[^>]*><button [^>]*type="submit"[^>]*>${retry}</button></form>`,
      ),
    );
    expect(html).not.toContain(en.security.sessions.none);
    expect(html).not.toContain('fixture history response');
    expect(read.mock.calls).toEqual([[sessionsPath], [historyPath]]);
  },
);

it.each([401, 403])(
  'keeps both panels unavailable on a history authorization denial (%s)',
  async (status) => {
    read
      .mockResolvedValueOnce([device, other])
      .mockRejectedValueOnce(serverError(status, 'Fixture denial'));
    const html = await render();
    expect(html).toContain('Fixture denial');
    expect(html).not.toContain(device.sessionId);
    expect(html).not.toContain(other.sessionId);
    expect(html).not.toContain('fixture-bulk-revoke');
    expect(html).not.toContain(historyUnavailable);
  },
);

it('never presents cached or fabricated device actions when the device read fails', async () => {
  read
    .mockRejectedValueOnce(serverError(503, 'Fixture unavailable'))
    .mockResolvedValueOnce([historyRow]);
  const html = await render();
  expect(html).toContain('Fixture unavailable');
  expect(html).not.toContain('fixture-bulk-revoke');
  expect(html).not.toContain('Fixture City');
});

it('distinguishes an authorized empty history from unavailable history', async () => {
  read.mockResolvedValueOnce([device, other]).mockResolvedValueOnce([]);
  const html = await render();
  expect(html).toContain('fixture-bulk-revoke-1');
  expect(html).toContain(en.security.sessions.none);
  expect(html).not.toContain(historyUnavailable);
});

it('still presents authorized records and exact existing action inputs', async () => {
  const html = await render();
  expect(html).toContain('Fixture City');
  expect(html).toContain('fixture-bulk-revoke-1');
  expect(html).toContain(device.sessionId);
  expect(html).toContain(other.sessionId);
  expect(html).not.toContain(historyUnavailable);
});
