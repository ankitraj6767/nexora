import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import type { ReactElement } from 'react';
import { jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
import { brand } from '@nexora/design-tokens';
import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { getViewer } from '@/lib/viewer';
import * as readback from './invite-readback';
import type { InviteListRead, InviteListRecovery } from './invite-readback';

vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
vi.mock('@/lib/viewer', () => ({ getViewer: vi.fn() }));
const owner = '11111111-1111-4111-8111-111111111111';
const changed = '33333333-3333-4333-8333-333333333333';
const invite = '22222222-2222-4222-8222-222222222222';

const compiled = ts.transpileModule(readFileSync(new URL('./page.tsx', import.meta.url), 'utf8'), {
  fileName: 'page.tsx',
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
});
const dependencies: Record<string, unknown> = {
  'react/jsx-runtime': { jsx, jsxs },
  'next/link': { default: () => null },
  '@nexora/design-tokens': { brand },
  '@/lib/api': { api, ApiError },
  '@/lib/viewer': { getViewer },
  '@/i18n/server': {
    getT: () => Promise.resolve((key: string) => key),
    getFormatLocale: () => Promise.resolve('en-US'),
  },
  '../security/passkey-session': { currentPasskeyBinding: () => Promise.resolve('binding') },
  '../security/step-up-actions': { verifyCurrentStepUpScope: () => Promise.resolve({ ok: true }) },
  './InviteLinksPanel': { InviteLinksPanel: () => null },
  './invite-readback': readback,
};
const route: { default?: typeof import('./page').default } = {};
const load = compileFunction(compiled.outputText, ['exports', 'require']) as (
  exports: typeof route,
  require: (specifier: string) => unknown,
) => void;
load(route, (specifier: string) => {
  if (!(specifier in dependencies)) throw new Error(`Unexpected dependency: ${specifier}`);
  return dependencies[specifier];
});

async function panel(cursor?: string) {
  if (!route.default) throw new Error('Actual invite page export missing');
  const screen = (await route.default({
    searchParams: Promise.resolve({ cursor }),
  })) as ReactElement<{
    children: unknown[];
  }>;
  return (
    screen.props.children[1] as ReactElement<{
      initial: InviteListRead;
      owner?: { userId: string; binding: string };
      recover?: InviteListRecovery;
    }>
  ).props;
}

beforeEach(() => vi.resetAllMocks());

it('ties the actual first-page action to the rendered viewer rather than to a later action caller', async () => {
  vi.mocked(api).mockResolvedValueOnce({ items: [] });
  vi.mocked(getViewer).mockResolvedValueOnce({
    kind: 'signed-in',
    me: { userId: owner, isSelf: true },
  });
  const props = await panel();
  expect(Object.keys(props).sort()).toEqual(['cursor', 'initial', 'locale', 'owner', 'recover']);
  expect(props.recover).toBeTypeOf('function');
  vi.mocked(api).mockResolvedValueOnce({ userId: changed });
  expect(await props.recover?.(invite)).toBeNull();
  expect(vi.mocked(api).mock.calls.map(([path]) => path)).toEqual([
    '/api/v1/invites?limit=20',
    '/api/v1/users/me',
  ]);
});

it('leaves later-cursor and anonymous initial rendering alone, including existing endpoint errors', async () => {
  vi.mocked(getViewer).mockResolvedValueOnce({
    kind: 'signed-in',
    me: { userId: owner, isSelf: true },
  });
  vi.mocked(api).mockRejectedValueOnce(new ApiError(400, undefined, 'Invalid previous cursor.'));
  expect(await panel('opaque+cursor=')).toMatchObject({
    initial: { page: null, error: 'Invalid previous cursor.' },
    recover: undefined,
  });
  expect(api).toHaveBeenCalledExactlyOnceWith(
    '/api/v1/invites?limit=20&cursor=opaque%2Bcursor%3D',
    expect.objectContaining({ expectedStatus: 200, noRetry: true, rejectRedirect: true }),
  );
  expect(getViewer).toHaveBeenCalledTimes(1);
  vi.mocked(api).mockResolvedValueOnce({ items: [] });
  vi.mocked(getViewer).mockResolvedValueOnce({ kind: 'expired' });
  expect((await panel()).recover).toBeUndefined();
});
