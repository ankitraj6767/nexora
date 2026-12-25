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
import { loadDeletionStatus } from './deletion-status';
import { parseRequestHistory, requestTypeLabels } from './request-history';

const read = vi.hoisted(() => vi.fn());
vi.mock('@/lib/api', async () => ({
  ...(await vi.importActual<typeof import('@/lib/api')>('@/lib/api')),
  api: read,
}));

const statusPath = '/api/v1/users/me/deletion-status';
const historyPath = '/api/v1/users/me/data-requests';
const ownRequest = '11111111-1111-4111-8111-111111111111';
const historicRequest = '22222222-2222-4222-8222-222222222222';
const historyRow = {
  type: 'DELETION',
  status: 'VERIFIED',
  requestId: historicRequest,
  cancellable: true,
  downloadable: false,
  createdAt: '2026-05-29T10:00:00Z',
};
const open = (phase = 'VERIFIED', cancellable = true) => ({
  state: 'OPEN',
  request: {
    requestId: ownRequest,
    phase,
    effectiveAt: '2026-06-30T10:00:00.000001Z',
    cancellable,
    otherPrivateField: 'fixture-not-for-the-view',
  },
});

const deps: Record<string, unknown> = {
  'react/jsx-runtime': { Fragment, jsx, jsxs },
  'next/link': {
    __esModule: true,
    default: ({ href, children }: { href: string; children: ReactNode }) =>
      createElement('a', { href }, children),
  },
  '@/lib/api': { api: read, ApiError },
  '@/lib/format': { absoluteTime, relativeTime },
  '@/i18n/server': { getT: () => Promise.resolve(createTranslator('en', en)) },
  './ExportPanel': { ExportPanel: () => createElement('div', null, 'fixture-export-panel') },
  './DangerZone': {
    LifecycleScopeProvider: ({ children }: { children: ReactNode }) => children,
    DangerZone: (props: { mode: string }) =>
      createElement('button', null, 'fixture-action-' + props.mode),
  },
  '@/lib/viewer': {
    getViewer: () =>
      Promise.resolve({
        kind: 'signed-in',
        me: { userId: '0195cbb9-ec7a-7501-b234-2ed90fd4c210' },
      }),
  },
  '../security/passkey-session': {
    currentPasskeyBinding: () => Promise.resolve('fixture-binding'),
  },
  './deletion-status': { loadDeletionStatus },
  './request-history': { parseRequestHistory, requestTypeLabels },
};
const source = readFileSync(new URL('./page.tsx', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  fileName: 'page.tsx',
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
});
const page = {} as { default: typeof import('./page').default };
const load = compileFunction(outputText, ['exports', 'require']) as (
  exports: typeof page,
  require: (specifier: string) => unknown,
) => void;
load(page, (specifier) => {
  if (!(specifier in deps)) throw new Error('Unexpected dependency: ' + specifier);
  return deps[specifier];
});

const render = async () =>
  renderToStaticMarkup(await page.default({ searchParams: Promise.resolve({}) }));

function fixture(status: unknown, history: unknown, headers?: Headers) {
  read.mockImplementation((path: string, options?: { onHeaders?: (headers: Headers) => void }) => {
    if (path === historyPath) {
      return history instanceof Error ? Promise.reject(history) : Promise.resolve(history);
    }
    if (path !== statusPath) throw new Error('Unexpected path');
    if (status instanceof Error) return Promise.reject(status);
    options?.onHeaders?.(headers ?? new Headers({ 'Cache-Control': 'private, no-store' }));
    return Promise.resolve(status);
  });
}

function statusText(html: string) {
  return html.split('<section aria-labelledby="deletion-status"')[1]?.split('</section>')[0] ?? '';
}

beforeEach(() => {
  read.mockReset();
});

it('shows the own verified deletion even when capped history did not contain it', async () => {
  fixture(open(), []);
  const html = await render();
  expect(statusText(html)).toContain(en.accountData.pendingTitle);
  expect(statusText(html)).toContain(en.accountData.deletionStatusDate);
  expect(html).not.toContain(ownRequest);
  expect(html).not.toContain('fixture-not-for-the-view');
  expect(html).toContain('fixture-action-cancel-deletion');
  expect(html).not.toContain('fixture-action-delete');
  expect(read.mock.calls).toEqual([
    [
      statusPath,
      expect.objectContaining({
        cache: 'no-store',
        noRetry: true,
        rejectRedirect: true,
        expectedStatus: 200,
        boundedJsonBytes: 2048,
      }),
    ],
    [historyPath],
  ]);
});

it('labels deletion in progress and withholds stale history cancel availability', async () => {
  fixture(open('IN_PROGRESS', false), [historyRow]);
  const html = await render();
  expect(statusText(html)).toContain(en.accountData.deletionStatusStarted);
  expect(statusText(html)).not.toContain(en.accountData.deletionStatusDate);
  expect(statusText(html)).not.toContain('fixture-action-cancel-deletion');
  expect(html).not.toContain('fixture-action-cancel-deletion');
  expect(html).not.toContain('fixture-action-delete');
});

it('uses current-none, not a stale history cancellation flag', async () => {
  fixture({ state: 'NONE' }, [historyRow]);
  const html = await render();
  expect(statusText(html)).toContain(en.accountData.deletionStatusNone);
  expect(statusText(html)).not.toContain(en.accountData.pendingTitle);
  expect(html).not.toContain('fixture-action-cancel-deletion');
  expect(html).toContain('fixture-action-delete');
});

it('keeps exact own status visible when history independently fails', async () => {
  fixture(open('RECEIVED'), new ApiError(503, undefined, 'fixture-history-only'));
  const html = await render();
  expect(statusText(html)).toContain(en.accountData.deletionStatusReceived);
  expect(statusText(html)).not.toContain(en.accountData.deletionStatusUnavailable);
  expect(html).toContain('fixture-history-only');
  expect(html).toContain('fixture-export-panel');
});

it.each([
  undefined,
  { state: 'NONE', request: null },
  { state: 'OPEN', request: { ...open().request, requestId: 'wrong identity' } },
  { state: 'OPEN', request: { ...open().request, phase: 'COMPLETED' } },
  { state: 'OPEN', request: { ...open().request, effectiveAt: '2026-02-30T11:05:00Z' } },
  { state: 'OPEN', request: { ...open().request, cancellable: false } },
  new ApiError(401, undefined, 'fixture-internal-session-detail'),
  new ApiError(200, undefined, 'fixture-oversized-detail'),
])(
  'treats an unexpected or unavailable receipt as unknown and withholds lifecycle actions',
  async (data) => {
    fixture(data, [historyRow]);
    const html = await render();
    expect(statusText(html)).toContain(en.accountData.deletionStatusUnavailable);
    expect(statusText(html)).not.toContain(en.accountData.deletionStatusNone);
    expect(html).not.toContain('fixture-action-cancel-deletion');
    expect(html).not.toContain('fixture-action-delete');
    expect(html).not.toContain('fixture-internal-session-detail');
    expect(html).not.toContain('fixture-oversized-detail');
  },
);

it.each([
  new Headers({ 'Cache-Control': 'public, max-age=600' }),
  new Headers({ 'Cache-Control': 'private, no-store', 'Content-Range': 'bytes 0-10/20' }),
])('discards unprivate and partial replies before interpreting status', async (headers) => {
  fixture({ state: 'NONE' }, [], headers);
  const html = await render();
  expect(statusText(html)).toContain(en.accountData.deletionStatusUnavailable);
  expect(statusText(html)).not.toContain(en.accountData.deletionStatusNone);
});

it.each([
  [open(), 'pendingTitle'],
  [{ state: 'NONE' }, 'deletionStatusNone'],
  [new ApiError(401, undefined, 'fixture-auth-unavailable'), 'deletionStatusUnavailable'],
  [{ state: 'OPEN', request: {} }, 'deletionStatusUnavailable'],
] as const)(
  'explicit cancellation recheck is read-only regardless of native status %#',
  async (status, key) => {
    fixture(status, new Error('Do not load history in recovery'));
    const html = renderToStaticMarkup(
      await page.default({ searchParams: Promise.resolve({ deletionStatus: 'check' }) }),
    );
    expect(statusText(html)).toContain(en.accountData[key]);
    expect(html).not.toContain('fixture-history-only');
    expect(html).not.toContain('fixture-action');
    expect(html).not.toContain('fixture-export-panel');
    expect(html).not.toContain(ownRequest);
    expect(read).toHaveBeenCalledExactlyOnceWith(
      statusPath,
      expect.objectContaining({
        cache: 'no-store',
        noRetry: true,
        rejectRedirect: true,
        expectedStatus: 200,
      }),
    );
  },
);
